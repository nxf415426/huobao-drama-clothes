import assert from 'node:assert/strict'
import { test } from 'node:test'
import { mkdtemp, mkdir, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createRequire } from 'node:module'
import { execFileSync } from 'node:child_process'
import { eq } from 'drizzle-orm'

const root = await mkdtemp(join(tmpdir(), 'huobao-export-'))
process.env.SQLITE_PATH = join(root, 'fixture.sqlite3')
process.env.HUOBAO_DATA_DIR = root
process.env.STORAGE_PATH = join(root, 'media')
process.env.MYSQL_AUTO_IMPORT = 'false'
const { db, schema } = await import('../src/db/index.js')
const { default: merge } = await import('../src/routes/merge.js')
const req = createRequire(import.meta.url)
const ffmpeg = process.env.FFMPEG_BIN || req('ffmpeg-static')
const ffprobe = process.env.FFPROBE_BIN || req('ffprobe-static').path
const ts = { createdAt: new Date().toISOString(), updatedAt: new Date().toISOString() }

test('real FFmpeg export merges two selected local shots in timeline order', async () => {
  const dir = join(root, 'media', 'videos')
  await mkdir(dir, { recursive: true })
  for (const [name, color] of [['red', 'red'], ['blue', 'blue']]) {
    execFileSync(ffmpeg, ['-hide_banner','-loglevel','error','-f','lavfi','-i','color=c='+color+':s=160x90:r=24:d=0.5',
      '-c:v','libx264','-pix_fmt','yuv420p','-y',join(dir,name+'.mp4')])
  }
  const drama = db.insert(schema.dramas).values({ title: 'export fixture', ...ts }).returning().get()
  const ep = db.insert(schema.episodes).values({ dramaId: drama.id, title: 'test', episodeNumber: 1, ...ts }).returning().get()
  const shots = db.insert(schema.storyboards).values([
    { episodeId: ep.id, storyboardNumber: 1, videoUrl: 'static/videos/red.mp4', ...ts },
    { episodeId: ep.id, storyboardNumber: 2, videoUrl: 'static/videos/blue.mp4', ...ts },
  ]).returning().all()
  const response = await merge.request('/episodes/'+ep.id+'/merge',{method:'POST', headers:{'content-type':'application/json'},
    body: JSON.stringify({ storyboard_ids: [shots[1].id, shots[0].id] }) })
  assert.equal(response.status, 200, await response.clone().text())
  const id = (await response.json()).data.merge_id
  let row = db.select().from(schema.videoMerges).where(eq(schema.videoMerges.id,id)).get()!
  for (let i = 0; i < 200 && row.status === 'processing'; i++) {
    await new Promise(r => setTimeout(r,50))
    row = db.select().from(schema.videoMerges).where(eq(schema.videoMerges.id,id)).get()!
  }
  assert.equal(row.status,'completed',row.errorMsg || '')
  assert.deepEqual(JSON.parse(row.scenes!),['static/videos/red.mp4','static/videos/blue.mp4'])
  const epAfter = db.select().from(schema.episodes).where(eq(schema.episodes.id,ep.id)).get()!
  assert.ok(epAfter.videoUrl)
  const file = join(root,'media',epAfter.videoUrl.replace(/^\/?static\//,''))
  const duration = Number(execFileSync(ffprobe,['-v','error','-show_entries','format=duration','-of','default=noprint_wrappers=1:nokey=1',file],{encoding:'utf8'}).trim())
  assert.ok(duration >= 0.9 && duration <= 1.2, String(duration))
})
test.after(async () => { db.$client.close(); await rm(root,{recursive:true,force:true}) })
