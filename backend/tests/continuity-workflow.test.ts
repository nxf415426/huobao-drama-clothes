import assert from 'node:assert/strict'
import { mkdtempSync, mkdirSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { eq } from 'drizzle-orm'

const root = mkdtempSync(join(tmpdir(), 'huobao-continuity-test-'))
process.env.SQLITE_PATH = join(root, 'db.sqlite')
process.env.STORAGE_PATH = join(root, 'media')
const { db, schema } = await import('../src/db/index.js')
const { default: tasks } = await import('../src/routes/tasks.js')
const { findContinuityEvidence } = await import('../src/services/continuity-evidence.js')
const { buildAgentRequestContext } = await import('../src/agents/context.js')
const { storyboardTools, startStoryboardDraft, publishStoryboardDraft, commitStoryboardDraft } = await import('../src/agents/tools/storyboard-tools.js')
const ts = { createdAt: new Date().toISOString(), updatedAt: new Date().toISOString() }
const drama = () => db.insert(schema.dramas).values({ title: 'test', ...ts }).returning().get()
const episode = (dramaId: number, n: number, scriptContent: string) => db.insert(schema.episodes)
  .values({ dramaId, episodeNumber: n, title: `第 ${n} 集`, scriptContent, ...ts }).returning().get()
const shots = (episodeId: number) => db.select().from(schema.storyboards).where(eq(schema.storyboards.episodeId, episodeId)).all()

test('video preflight and submission reject missing images and impossible indexes before enqueue', async () => {
  const dir = join(root, 'media', 'uploads')
  mkdirSync(dir, { recursive: true })
  writeFileSync(join(dir, 'portrait.png'), 'fixture')
  const refs = ['static/uploads/missing.png', 'static/uploads/portrait.png']
  const body = { type: 'video', prompt: '@图片2妈妈', reference_image_urls: refs }
  const post = (path: string, data: unknown) => tasks.request(path, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(data) })
  const preview = await post('/video-preflight', { shots: [
    { ...body, storyboard_id: 1 },
    { ...body, storyboard_id: 2, reference_image_urls: refs.slice(1) },
    { ...body, storyboard_id: 3, prompt: '@图片1妈妈', reference_image_urls: refs.slice(1) },
  ] })
  const response = (await preview.json()).data
  assert.match(response[0].error, /参考图 1 无法读取/)
  assert.match(response[1].error, /不存在的参考图/)
  assert.equal(response[2].error, null)
  assert.equal((await post('/', body)).status, 400)
  assert.equal(db.select().from(schema.sysTask).all().length, 0)
})

test('incomplete and failed drafts leave both scenes intact; commit only replaces the reviewed scene', async () => {
  const project = drama()
  const ep = episode(project.id, 1, '## S01 | 夜市\n整理摊位\n## S02 | 医院\n拿起病历')
  const old = db.insert(schema.storyboards).values([
    { episodeId: ep.id, storyboardNumber: 1, scriptSceneKey: 'S01', videoPrompt: '人工修改', videoUrl: 'static/video.mp4', ...ts },
    { episodeId: ep.id, storyboardNumber: 2, scriptSceneKey: 'S02', ...ts },
  ]).returning().all()
  const requestContext = buildAgentRequestContext({ episodeId: ep.id, dramaId: project.id, language: 'zh' })
  const draft = startStoryboardDraft(ep.id, project.id, 'S02')
  requestContext.set('storyboardDraft' as never, draft as never)
  const context = { requestContext }
  const read = await storyboardTools.readStoryboardContext.execute!({}, context)
  assert.ok('script' in read && !read.script?.includes('夜市'))
  await storyboardTools.saveStoryboards.execute!({ replace_existing: true, storyboards: [{ shot_number: 1, script_scene_key: 'S02' }] }, context)
  await storyboardTools.saveStoryboards.execute!({ storyboards: [{ shot_number: 2, script_scene_key: 'S02', character_ids: [9999] }] }, context)
  const unfinished = await storyboardTools.finishStoryboards.execute!({ count: 1 }, context)
  assert.ok('error' in unfinished)
  assert.throws(() => publishStoryboardDraft(draft), /尚未完成/)
  assert.deepEqual(shots(ep.id), old)
  await storyboardTools.saveStoryboards.execute!({ storyboards: [{ shot_number: 2, script_scene_key: 'S02' }] }, context)
  await storyboardTools.finishStoryboards.execute!({ count: 2 }, context)
  const preview = publishStoryboardDraft(draft)
  assert.deepEqual(preview.removed.map(shot => shot.number), [2])
  assert.deepEqual(preview.added.map(shot => shot.number), [2, 3])
  assert.deepEqual(shots(ep.id), old)
  commitStoryboardDraft(preview.token, ep.id)
  const final = shots(ep.id)
  assert.deepEqual(final.find(shot => shot.id === old[0].id), old[0])
  assert.equal(final.filter(shot => shot.scriptSceneKey === 'S02').length, 2)
  assert.throws(() => commitStoryboardDraft(preview.token, ep.id), /已过期/)
})

test('continuity retrieval isolates projects and time, and does not recall an edited or deleted passage', () => {
  const project = drama()
  const previous = episode(project.id, 1, '## S01 | 医院\n陈姐右手骨折，一周内不能负重。')
  const current = episode(project.id, 2, '妈妈提箱子。')
  episode(project.id, 3, '## S01 | 未来\n妈妈右手已经康复。')
  episode(drama().id, 1, '## S01 | 别的项目\n妈妈右手有一个印记。')
  const shot = db.insert(schema.storyboards).values({ episodeId: current.id, storyboardNumber: 1, description: '妈妈用右手提箱子', ...ts }).returning().get()
  const mom = db.insert(schema.characters).values({ dramaId: project.id, name: '妈妈', ...ts }).returning().get()
  db.insert(schema.storyboardCharacters).values({ storyboardId: shot.id, characterId: mom.id }).run()
  assert.deepEqual(findContinuityEvidence(shot.id, '右手 骨折').evidence, [])
  const evidence = findContinuityEvidence(shot.id, '右手 骨折', '陈姐').evidence
  assert.deepEqual(evidence.map(source => [source.episode_number, source.scene_key]), [[1, 'S01']])
  assert.match(evidence[0].quote, /一周内不能负重/)
  db.update(schema.episodes).set({ scriptContent: '## S01 | 医院\n妈妈购买药品。' }).where(eq(schema.episodes.id, previous.id)).run()
  assert.deepEqual(findContinuityEvidence(shot.id, '右手 骨折', '陈姐').evidence, [])
  db.update(schema.episodes).set({ scriptContent: '', content: '妈妈右手骨折' }).where(eq(schema.episodes.id, previous.id)).run()
  assert.deepEqual(findContinuityEvidence(shot.id, '右手 骨折').evidence, [])
  db.update(schema.episodes).set({ scriptContent: '妈妈右手骨折', deletedAt: ts.updatedAt }).where(eq(schema.episodes.id, previous.id)).run()
  assert.deepEqual(findContinuityEvidence(shot.id, '右手 骨折').evidence, [])
})

test('draft rejects scene-binding changes made after review', async () => {
  const project = drama()
  const ep = episode(project.id, 1, '## S01 | 夜市\n整理摊位')
  const old = db.insert(schema.storyboards).values({ episodeId: ep.id, storyboardNumber: 1, scriptSceneKey: 'S01', description: '保留原镜头', ...ts }).returning().get()
  const requestContext = buildAgentRequestContext({ episodeId: ep.id, dramaId: project.id, language: 'zh' })
  const draft = startStoryboardDraft(ep.id, project.id, 'S01')
  requestContext.set('storyboardDraft' as never, draft as never)
  const context = { requestContext }
  await storyboardTools.saveStoryboards.execute!({ storyboards: [{ shot_number: 1, script_scene_key: 'S01', description: '新镜头' }] }, context)
  await storyboardTools.finishStoryboards.execute!({ count: 1 }, context)
  const preview = publishStoryboardDraft(draft)
  assert.equal(preview.removed[0].description, '保留原镜头')
  assert.equal(preview.added[0].description, '新镜头')
  db.update(schema.episodes).set({ sceneCostumes: { S01: { '1': 'default' } } }).where(eq(schema.episodes.id, ep.id)).run()
  assert.throws(() => commitStoryboardDraft(preview.token, ep.id), /已更改/)
  assert.deepEqual(shots(ep.id), [old])
})

test('continuity HTTP route sends only retrieved evidence to a local model; rejects fake citations', async () => {
  const { createServer } = await import('node:http')
  const { default: agent } = await import('../src/routes/agent.js')
  const project = drama()
  const prior = episode(project.id, 1, '## S01 | 医院\n妈妈右手骨折，一周内不能负重。')
  const current = episode(project.id, 2, '## S01 | 医院\n次日，妈妈用左手拿病历。')
  const shot = db.insert(schema.storyboards).values({ episodeId: current.id, storyboardNumber: 1, scriptSceneKey: 'S01', description: '妈妈用右手提箱子', ...ts }).returning().get()
  const source = String(prior.id) + ':S01'
  let evidenceId = source
  let calls = 0
  let requestPayload = ''
  const server = createServer(async (req, res) => {
    calls++
    const chunks: Buffer[] = []
    for await (const chunk of req) chunks.push(Buffer.from(chunk))
    requestPayload = Buffer.concat(chunks).toString('utf8')
    res.setHeader('content-type', 'application/json')
    res.end(JSON.stringify({
      id: 'test-completion', object: 'chat.completion', created: 1, model: 'gpt-4o-mini',
      choices: [{ index: 0, message: { role: 'assistant', content: JSON.stringify({ findings: [{ message: '建议复核右手伤情', evidence_id: evidenceId }] }) }, finish_reason: 'stop' }],
      usage: { prompt_tokens: 20, completion_tokens: 12, total_tokens: 32 },
    }))
  })
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
  try {
    const address = server.address()
    assert.ok(address && typeof address !== 'string')
    const config = db.insert(schema.aiServiceConfigs).values({
      name: 'local mock only', serviceType: 'text', provider: 'openai', baseUrl: 'http://127.0.0.1:' + address.port + '/v1',
      apiKey: 'local-test-only', model: '["gpt-4o-mini"]', ...ts,
    }).returning().get()
    const post = (analyze: boolean, keywords = '右手 骨折') => agent.request('/continuity/check', {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ storyboard_id: shot.id, keywords, analyze, config_id: config.id, model: 'gpt-4o-mini' }),
    })
    const retrieval = await post(false)
    assert.equal(retrieval.status, 200)
    const local = (await retrieval.json()).data
    assert.equal(local.analyzed, false)
    assert.equal(local.evidence[0].id, source)
    assert.equal(calls, 0)
    const empty = await post(true, '不存在的关键词')
    assert.equal(empty.status, 200)
    assert.equal(calls, 0)
    const checked = await post(true)
    assert.equal(checked.status, 200, await checked.clone().text())
    const result = (await checked.json()).data
    assert.equal(result.analyzed, true)
    assert.equal(result.findings[0].evidence_id, source)
    assert.match(requestPayload, /一周内不能负重/)
    assert.match(requestPayload, /次日，妈妈用左手拿病历/)
    assert.equal(calls, 1)
    evidenceId = 'invented-source'
    const rejected = await post(true)
    assert.equal(rejected.status, 400)
  } finally {
    await new Promise<void>(resolve => server.close(() => resolve()))
  }
})
