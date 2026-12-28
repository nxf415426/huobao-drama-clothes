/**
 * Offline browser acceptance: real bundled UI + Hono + isolated SQLite + local model stub.
 * Run from backend: node --import tsx tests/continuity-browser.smoke.mjs
 * Build frontend first (npm run generate). Set BROWSER_BIN to Chromium/Edge if needed.
 * Never uses the user's database or any paid provider.
 */
import assert from 'node:assert/strict'
import { mkdtemp, mkdir, access } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { tmpdir } from 'node:os'
import { spawn } from 'node:child_process'
import { createServer } from 'node:http'
import { randomUUID } from 'node:crypto'
import sharp from 'sharp'
import { eq } from 'drizzle-orm'

const root = await mkdtemp(join(tmpdir(), 'huobao-ui-acceptance-'))
const media = join(root, 'media')
await mkdir(join(media, 'fixtures'), { recursive: true })
const availablePort = async () => {
  const s = createServer()
  await new Promise(r => s.listen(0, '127.0.0.1', r))
  const port = s.address().port
  await new Promise(r => s.close(r))
  return port
}
const appPort = await availablePort(), cdpPort = await availablePort()
const origin = 'http://127.0.0.1:' + appPort
const env = { ...process.env, SQLITE_PATH: join(root, 'fixture.sqlite3'), STORAGE_PATH: media,
  HUOBAO_DATA_DIR: root, MYSQL_AUTO_IMPORT: 'false', FRONTEND_DIST: resolve('../frontend/.output/public'), PORT: String(appPort) }
Object.assign(process.env, env)
await access(join(env.FRONTEND_DIST, 'index.html'))

const { db, schema } = await import('../src/db/index.ts')
const ts = { createdAt: new Date().toISOString(), updatedAt: new Date().toISOString() }
const demo = db.insert(schema.dramas).values({ title: '离线验收：夜市与医院', ...ts }).returning().get()
const prior = db.insert(schema.episodes).values({ dramaId: demo.id, episodeNumber: 1, title: '第一集', scriptContent: '## S01 | 医院\n妈妈右手骨折，一周内不能负重。', ...ts }).returning().get()
const images = {}
for (const [name, color] of Object.entries({ default: '#a4b5d2', apron: '#d99460', casual: '#63a7a2', scene: '#bcb5a2' })) {
  const file = 'fixtures/' + name + '.png'
  await sharp({ create: { width: 160, height: 100, channels: 3, background: color } }).png().toFile(join(media, file))
  images[name] = 'static/' + file
}
const apron = randomUUID(), casual = randomUUID()
const mom = db.insert(schema.characters).values({ dramaId: demo.id, name: '妈妈', imageUrl: images.default,
  costumeVariants: [{ id: apron, name: '围裙', image_url: images.apron }, { id: casual, name: '便装', image_url: images.casual }], ...ts }).returning().get()
let modelCalls = 0
const fake = createServer(async (req, res) => {
  const chunks = []
  for await (const chunk of req) chunks.push(Buffer.from(chunk))
  const body = JSON.parse(Buffer.concat(chunks).toString())
  modelCalls++
  const functions = (body.tools || []).map(t => t.function?.name).filter(Boolean)
  const toolResults = (body.messages || []).filter(m => m.role === 'tool').length
  const save = functions.find(n => /savestoryboards|save_storyboards/i.test(n))
  const finish = functions.find(n => /finishstoryboards|finish_storyboards/i.test(n))
  let message = { role: 'assistant', content: '已生成局部草稿' }
  let finishReason = 'stop'
  if (save && finish && toolResults < 2) {
    const fn = toolResults === 0 ? save : finish
    const args = toolResults === 0 ? { replace_existing: true, storyboards: [
      { shot_number: 1, script_scene_key: 'S02', title: '医院新镜头一', description: '妈妈左手拿病历', video_prompt: '@妈妈拿病历', character_ids: [mom.id], duration: 5 },
      { shot_number: 2, script_scene_key: 'S02', title: '医院新镜头二', description: '妈妈在走廊休息', video_prompt: '@妈妈休息', character_ids: [mom.id], duration: 5 },
    ] } : { count: 2 }
    message = { role: 'assistant', content: null, tool_calls: [{ id: 'call_' + modelCalls, type: 'function', function: { name: fn, arguments: JSON.stringify(args) } }] }
    finishReason = 'tool_calls'
  }
  res.setHeader('content-type', 'application/json')
  res.end(JSON.stringify({ id: 'fixture-' + modelCalls, object: 'chat.completion', created: 1, model: 'gpt-4o-mini',
    choices: [{ index: 0, message, finish_reason: finishReason }], usage: { prompt_tokens: 50, completion_tokens: 30, total_tokens: 80 } }))
})
await new Promise(r => fake.listen(0, '127.0.0.1', r))
const baseUrl = 'http://127.0.0.1:' + fake.address().port + '/v1'
const textCfg = db.insert(schema.aiServiceConfigs).values({ name: 'local mock text', serviceType: 'text', provider: 'openai', apiKey: 'fixture', model: '["gpt-4o-mini"]', baseUrl, ...ts }).returning().get()
const imgCfg = db.insert(schema.aiServiceConfigs).values({ name: 'offline image', serviceType: 'image', provider: 'openai', apiKey: 'fixture', model: '["gpt-image-2"]', baseUrl, ...ts }).returning().get()
const vidCfg = db.insert(schema.aiServiceConfigs).values({ name: 'offline video', serviceType: 'video', provider: 'minimax', apiKey: 'fixture', model: '["MiniMax-H3"]', baseUrl, ...ts }).returning().get()
const ep = db.insert(schema.episodes).values({ dramaId: demo.id, episodeNumber: 2, title: '第二集',
  scriptContent: '## S01 | 夜市\n妈妈整理摊位。\n## S02 | 医院\n妈妈查看病历。', sceneCostumes: { S01: { [mom.id]: apron }, S02: { [mom.id]: casual } },
  imageConfigId: imgCfg.id, videoConfigId: vidCfg.id, ...ts }).returning().get()
db.insert(schema.episodeCharacters).values({ episodeId: ep.id, characterId: mom.id, createdAt: ts.createdAt }).run()
const scene = db.insert(schema.scenes).values({ dramaId: demo.id, episodeId: ep.id, location: '场景', time: '白天', prompt: '场景', imageUrl: images.scene, ...ts }).returning().get()
db.insert(schema.episodeScenes).values({ episodeId: ep.id, sceneId: scene.id, createdAt: ts.createdAt }).run()
for (let n = 1; n <= 8; n++) {
  const shot = db.insert(schema.storyboards).values({ episodeId: ep.id, storyboardNumber: n, title: '原镜头' + n,
    description: '原始描述' + n, sceneId: scene.id, scriptSceneKey: n <= 4 ? 'S01' : 'S02',
    videoPrompt: n === 8 ? '@图片999妈妈' : '@妈妈走向门口', duration: 5, ...ts }).returning().get()
  db.insert(schema.storyboardCharacters).values({ storyboardId: shot.id, characterId: mom.id }).run()
}
const initial = db.select().from(schema.storyboards).where(eq(schema.storyboards.episodeId, ep.id)).all()
const app = spawn(process.execPath, ['--import', 'tsx', 'src/index.ts'], { env, windowsHide: true, stdio: ['ignore','pipe','pipe'] })
let logs = ''
for (const stream of [app.stdout, app.stderr]) stream.on('data', x => { logs = (logs + x).slice(-8000) })
const pause = ms => new Promise(r => setTimeout(r, ms))
async function wait(fn, label, ms = 20000) {
  const end = Date.now() + ms
  let last
  while (Date.now() < end) {
    try { const v = await fn(); if (v) return v } catch (e) { last = e }
    await pause(200)
  }
  throw Error('Timeout: ' + label + (last ? '; ' + last.message : ''))
}
let browser, ws
try {
  await wait(async () => (await fetch(origin + '/api/v1/health')).ok, 'backend health', 30000)
  const executable = process.env.BROWSER_BIN || 'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe'
  await access(executable)
  browser = spawn(executable, ['--headless=new', '--disable-gpu', '--disable-extensions', '--no-first-run',
    '--no-default-browser-check', '--disable-background-networking', '--user-data-dir=' + join(root,'browser'),
    '--remote-debugging-port=' + cdpPort, '--window-size=1440,1000', 'about:blank'], { windowsHide: true, stdio: 'ignore' })
  const tab = await wait(async () => (await (await fetch('http://127.0.0.1:' + cdpPort + '/json/list')).json()).find(t => t.type === 'page'), 'Edge CDP')
  ws = new WebSocket(tab.webSocketDebuggerUrl)
  await new Promise((r,j) => { ws.addEventListener('open',r,{once:true});ws.addEventListener('error',j,{once:true}) })
  const pending = new Map(), requests = [], errors = []
  let seq = 0
  ws.addEventListener('message', event => {
    const m = JSON.parse(event.data)
    if (m.id && pending.has(m.id)) { const done = pending.get(m.id); pending.delete(m.id); m.error ? done.reject(Error(m.error.message)) : done.resolve(m.result) }
    if (m.method === 'Network.requestWillBeSent') requests.push(m.params.request)
    if (m.method === 'Runtime.exceptionThrown') errors.push(m.params.exceptionDetails.text)
  })
  const cdp = (method,params={}) => new Promise((resolve,reject) => {
    const id=++seq; pending.set(id,{resolve,reject}); ws.send(JSON.stringify({id,method,params}))
    setTimeout(()=>{if(pending.delete(id))reject(Error('CDP timeout: '+method))},15000).unref()
  })
  const evaluate = async expression => {
    const result = await cdp('Runtime.evaluate',{expression,returnByValue:true,awaitPromise:true})
    if(result.exceptionDetails) throw Error(result.exceptionDetails.exception?.description || 'JS evaluation error')
    return result.result.value
  }
  const clickText = text => evaluate("(()=>{const el=[...document.querySelectorAll('button')].find(x=>x.textContent.trim() === "+JSON.stringify(text)+");if(!el)return false;el.click();return true})()")
  const contains = text => evaluate("document.body.innerText.includes("+JSON.stringify(text)+")")
  await cdp('Page.enable'); await cdp('Runtime.enable'); await cdp('Network.enable')
  await cdp('Page.addScriptToEvaluateOnNewDocument',{source:"try { localStorage.setItem('huobao:tours', '[\"episode\",\"home\",\"settings\"]'); } catch {}"})
  await cdp('Page.navigate',{url:origin+'/drama/'+demo.id+'/episode/2'})
  await wait(()=>contains('离线验收：夜市与医院'),'episode shell',30000)
  await wait(()=>clickText('视频制作'),'videos tab')
  await wait(()=>evaluate("document.querySelectorAll('.video-task-row').length === 8"),'eight shots')
  const clickShot = n => evaluate("document.querySelectorAll('.video-task-row')["+n+"].click();true")
  await clickShot(0)
  await wait(()=>contains('场次继承 · 围裙'),'S01 costume')
  await clickShot(4)
  await wait(()=>contains('场次继承 · 便装'),'S02 costume')
  console.log('PASS: real browser renders eight shots and different inherited costumes')

  await wait(()=>clickText('批量视频'),'preflight')
  await wait(()=>evaluate("!!document.querySelector('.batch-video-dialog') && document.querySelector('.batch-video-dialog').innerText.includes('#8')"),'invalid eighth shot blocked')
  const preflight = requests.find(r => r.url.endsWith('/tasks/video-preflight'))
  assert.ok(preflight?.postData)
  const submitted = JSON.parse(preflight.postData).shots
  assert.equal(submitted.length, 7)
  assert.ok(submitted[0].reference_image_urls.includes(images.apron))
  assert.ok(submitted[4].reference_image_urls.includes(images.casual))
  await wait(()=>clickText('取消'),'close preflight')
  console.log('PASS: real preflight request contains correct references and excludes invalid shot')

  await clickShot(4)
  await wait(()=>evaluate("!!document.querySelector('input[placeholder*=\"关键词\"]')"),'continuity input')
  await evaluate("(()=>{const e=document.querySelector('input[placeholder*=\"关键词\"]');e.value='右手 骨折';e.dispatchEvent(new Event('input',{bubbles:true}));return true})()")
  await wait(()=>clickText('检索历史'),'history search')
  await wait(()=>contains('一周内不能负重'),'source evidence')
  console.log('PASS: historical script evidence rendered in real browser')

  await wait(()=>clickText('重拆场次 S02'),'scene redraft')
  await wait(()=>contains('医院新镜头一'),'draft preview',45000)
  assert.equal(db.select().from(schema.storyboards).where(eq(schema.storyboards.episodeId,ep.id)).all().length,8)
  await wait(()=>clickText('取消'),'cancel draft')
  assert.equal(db.select().from(schema.storyboards).where(eq(schema.storyboards.episodeId,ep.id)).all().length,8)
  await wait(()=>clickText('重拆场次 S02'),'redraft again')
  await wait(()=>contains('医院新镜头一'),'draft preview again',45000)
  await wait(()=>clickText('应用草稿'),'apply draft')
  await wait(()=>evaluate("document.querySelectorAll('.video-task-row').length === 6"),'six shots after local redraft')
  const final=db.select().from(schema.storyboards).where(eq(schema.storyboards.episodeId,ep.id)).all()
  assert.deepEqual(final.filter(s=>s.scriptSceneKey==='S01'),initial.filter(s=>s.scriptSceneKey==='S01'))
  assert.equal(final.filter(s=>s.scriptSceneKey==='S02').length,2)
  assert.equal(db.select().from(schema.sysTask).all().length,0)
  console.log('PASS: mocked Agent draft → cancel → apply; unchanged scene kept and no video task submitted')
  // Simulate a provider submission with uncertain status, not a rejected or recoverable task.
  db.insert(schema.sysTask).values({type:'video',dramaId:demo.id,storyboardId:final.find(s=>s.scriptSceneKey==='S01').id,status:'failed',errorCode:'submission_unknown',errorMsg:'submission_uncertain',...ts}).run()
  await wait(()=>clickText('刷新'),'refresh unknown task')
  await wait(()=>contains('提交结果待确认'),'unknown status visible')
  await wait(()=>clickText('批量视频'),'open preflight with unknown submission')
  await wait(()=>evaluate("!!document.querySelector('.batch-video-dialog') && document.querySelector('.batch-video-dialog').innerText.includes('提交结果待确认')"),'unknown task blocked in batch')
  const repeatedPreflight=requests.filter(r=>r.url.endsWith('/tasks/video-preflight')).at(-1)
  assert.ok(repeatedPreflight?.postData)
  assert.equal(JSON.parse(repeatedPreflight.postData).shots.some(s=>s.storyboard_id===final.find(s=>s.scriptSceneKey==='S01').id),false)
  await wait(()=>clickText('取消'),'close unknown submission check')
  console.log('PASS: browser excludes uncertain submission from batch, no duplicate generation')
  console.log('Browser runtime exceptions:',errors.length)
  console.log('All browser acceptance checks passed')
} catch(e) {
  console.error(e, '\nBackend tail:\n', logs)
  process.exitCode=1
} finally {
  ws?.close()
  browser?.kill()
  app.kill()
  fake.close()
}
