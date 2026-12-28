/** Paid single-clip Seedance acceptance; never run as part of automated verification. */
import Database from 'better-sqlite3'
import { mkdir, readFile, writeFile, copyFile, access } from 'node:fs/promises'
import { resolve, join } from 'node:path'
import { execFileSync } from 'node:child_process'
import { createRequire } from 'node:module'
import { eq } from 'drizzle-orm'
const apron = process.argv.includes('--confirm-one-paid-seedance-apron')
if(!apron&&!process.argv.includes('--confirm-one-paid-seedance'))throw Error('Explicit current paid authorization required')
if(apron&&process.argv.includes('--confirm-one-paid-seedance'))throw Error('Choose exactly one approved clip')
const style=apron?'apron':'casual'
const look=apron?'暖橙围裙':'青绿开衫'
const reference=style+'.png'
const original=new Database('../data/huobao.sqlite3',{readonly:true,fileMustExist:true})
const cfg=original.prepare("select * from ai_service_configs where provider='volcengine' and service_type='video' and is_active=1 order by priority desc limit 1").get();original.close()
if(!cfg?.api_key||cfg.base_url.replace(/\/+$/,'')!=='https://api.firemux.cn/volcengine')throw Error('Unexpected configured endpoint')
const secret=cfg.api_key, model='doubao-seedance-2-0-mini-260615'
if(!JSON.parse(cfg.model).includes(model))throw Error('Approved model not configured')
const parent=resolve('../data/portfolio-live-demo-2026-12-28T08-35-50-712Z')
const previous=JSON.parse(await readFile(join(parent,'acceptance.json'),'utf8'))
if(previous.submissions?.length!==2||previous.submissions.some(x=>x.resolved_status!=='FAILED'))throw Error('Earlier Wan tasks not reconciled')
if(apron){const first=JSON.parse(await readFile(join(parent,'seedance-one','acceptance.json'),'utf8'));if(first.clip?.status!=='completed'||first.submissions?.length!==1)throw Error('Only the verified completed casual clip authorizes the complementary comparison')}
const root=join(parent,apron?'seedance-apron':'seedance-one')
const media=join(root,'static')
const manifestPath=join(root,'acceptance.json')
try{await access(manifestPath);throw Error('A paid Seedance attempt already exists; do not resubmit')}catch(e){if(e.code!=='ENOENT')throw e}
await mkdir(join(media,'references'),{recursive:true})
const expected=await readFile(join(parent,'static','references',reference))
await copyFile(join(parent,'static','references',reference),join(media,'references',reference))
process.env.SQLITE_PATH=':memory:'
process.env.HUOBAO_DATA_DIR=root
process.env.STORAGE_PATH=media
process.env.MYSQL_AUTO_IMPORT='false'
const log=console.log.bind(console)
for(const k of ['log','info','debug','warn','error'])console[k]=()=>{}
const clean=x=>String(x??'').split(secret).join('[REDACTED]').replace(/https?:\/\/[^\s"']+/g,'[URL]').replace(/Bearer\s+\S+/gi,'Bearer [REDACTED]').slice(0,350)
const manifest={created_at:new Date().toISOString(),model,approved_estimate_usd:apron?0.14:0.13,reference,duration:4,resolution:'480p',audio:false,submissions:[],usage:[],clip:null}
const save=()=>writeFile(manifestPath,JSON.stringify(manifest,null,2))
await save()
const allowedTasks=new Set(),downloads=new Set()
const realFetch=globalThis.fetch
globalThis.fetch=async(input,init={})=>{
  const u=new URL(typeof input==='string'||input instanceof URL?input:input.url)
  const method=(init.method||input?.method||'GET').toUpperCase()
  if(method==='POST'){
    if(u.origin!=='https://api.firemux.cn'||!u.pathname.endsWith('/api/v3/contents/generations/tasks')||manifest.submissions.length)throw Error('Blocked unapproved or repeated POST')
    const body=typeof init.body==='string'?JSON.parse(init.body):null
    const images=body?.content?.filter(x=>x.type==='image_url')||[]
    if(body?.model!==model||body?.resolution!=='480p'||body?.duration!==4||body?.generate_audio!==false||images.length!==1||images[0]?.role!=='reference_image'||!images[0]?.image_url?.url?.endsWith(expected.toString('base64'))||body.content.some(x=>!['text','image_url'].includes(x.type)))throw Error('Blocked request outside approval scope')
    manifest.submissions.push({started_at:new Date().toISOString(),model,duration:4,resolution:'480p',audio:false,reference})
    await save()
    log('Submitting the one authorized Seedance '+style+' clip')
  }else if(method==='GET'){
    if(u.origin==='https://api.firemux.cn'&&u.pathname.includes('/contents/generations/tasks/')){
      if(!allowedTasks.has(decodeURIComponent(u.pathname.split('/').at(-1))))throw Error('Blocked unapproved task query')
    }else if(!downloads.has(u.href))throw Error('Blocked unrelated download')
  }else throw Error('Blocked unrelated request')
  const resp=await realFetch(input,{...init,signal:AbortSignal.any([AbortSignal.timeout(90000),...(init.signal?[init.signal]:[])])})
  if(u.origin==='https://api.firemux.cn'){
    const headerId=resp.headers.get('X-Firemux-Task-Id')||resp.headers.get('X-Huobao-Task-Id')
    if(headerId)allowedTasks.add(headerId)
    try{
      const j=await resp.clone().json()
      if(j.id)allowedTasks.add(String(j.id))
      const url=j.video_url||j.content?.video_url||j.data?.video_url
      if(url)downloads.add(url)
      if(j.usage)manifest.usage.push(j.usage)
      if(method==='POST'){manifest.submissions[0].http=resp.status;manifest.submissions[0].provider_task_id=headerId||j.id||null;manifest.submissions[0].error=!resp.ok?clean(j.error?.message||j.message):undefined;await save()}
    }catch{}
  }
  return resp
}
const {db,schema}=await import('../src/db/index.ts')
const {default:tasks}=await import('../src/routes/tasks.ts')
const {default:merge}=await import('../src/routes/merge.ts')
const req=createRequire(import.meta.url),ffmpeg=req('ffmpeg-static'),ffprobe=req('ffprobe-static').path
const ts={createdAt:new Date().toISOString(),updatedAt:new Date().toISOString()}
const config=db.insert(schema.aiServiceConfigs).values({name:'isolated-seedance-test',serviceType:'video',provider:'volcengine',baseUrl:cfg.base_url,apiKey:secret,model:JSON.stringify([model]),isActive:true,...ts}).returning().get()
const drama=db.insert(schema.dramas).values({title:'原创验收 · 林雨',aspectRatio:'16:9',...ts}).returning().get()
const ep=db.insert(schema.episodes).values({dramaId:drama.id,episodeNumber:1,title:look+'参考图',resolution:'480p',videoConfigId:config.id,...ts}).returning().get()
const char=db.insert(schema.characters).values({dramaId:drama.id,name:'林雨',imageUrl:'static/references/'+reference,...ts}).returning().get()
const shot=db.insert(schema.storyboards).values({episodeId:ep.id,storyboardNumber:1,scriptSceneKey:'S01',title:look,description:'林雨轻轻抬手打招呼',videoPrompt:'@林雨轻轻抬手打招呼',duration:4,...ts}).returning().get()
db.insert(schema.storyboardCharacters).values({storyboardId:shot.id,characterId:char.id}).run()
const body={type:'video',storyboard_id:shot.id,drama_id:drama.id,model,config_id:config.id,
 prompt:'@图片1 是原创扁平动画角色林雨。固定中景，林雨保持参考图中的深色短发、金色发夹、'+(apron?'暖橙围裙与米白内搭':'青绿开衫与白色内搭')+'，轻轻抬手微笑打招呼，不切镜、不变装、不改变角色身份。四秒连续动作，无声，无台词，无音乐。',
 reference_image_urls:['static/references/'+reference],duration:4,resolution:'480p',aspect_ratio:'16:9',generate_audio:false,watermark:false}
const post=async(app,path,body)=>{const r=await app.request(path,{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(body)});return {status:r.status,json:await r.json()}}
const wait=ms=>new Promise(r=>setTimeout(r,ms))
try{
  const pre=await post(tasks,'/video-preflight',{shots:[body]})
  if(pre.status!==200||pre.json.data?.some(x=>x.error))throw Error('Preflight failed')
  manifest.preflight='passed';await save()
  const result=await post(tasks,'/',body)
  if(![200,201].includes(result.status))throw Error(clean(result.json.message||'enqueue failed'))
  const taskId=result.json.data.id
  if(!Number.isSafeInteger(taskId))throw Error('Unexpected local task result')
  const row=()=>db.select().from(schema.sysTask).where(eq(schema.sysTask.id,taskId)).get()
  let last=0,until=Date.now()+12*60*1000
  while(row()?.status==='processing'&&Date.now()<until){
    const t=row()
    if(t.taskId&&!manifest.submissions[0].provider_task_id){manifest.submissions[0].provider_task_id=t.taskId;await save()}
    if(Date.now()-last>30000){last=Date.now();log('Seedance delivery: '+t.status+' / '+(t.stage||'initial'))}
    await wait(1500)
  }
  const t=row()
  manifest.clip={status:t.status,provider_task_id:t.taskId,error:t.status==='completed'?undefined:clean(t.errorMsg)}
  if(t.status==='completed'&&t.localPath){
    let filename=join(media,t.localPath.replace(/^\/?static\//,''))
    let probe=JSON.parse(execFileSync(ffprobe,['-v','error','-show_streams','-show_format','-of','json',filename],{encoding:'utf8'}))
    if(probe.streams.some(s=>s.codec_type==='audio')){
      const silent=join(media,'videos','seedance-silent.mp4')
      execFileSync(ffmpeg,['-hide_banner','-loglevel','error','-i',filename,'-map','0:v:0','-c:v','copy','-an','-y',silent])
      filename=silent;db.update(schema.storyboards).set({videoUrl:'static/videos/seedance-silent.mp4'}).where(eq(schema.storyboards.id,shot.id)).run()
      probe=JSON.parse(execFileSync(ffprobe,['-v','error','-show_streams','-show_format','-of','json',filename],{encoding:'utf8'}))
    }
    const v=probe.streams.find(x=>x.codec_type==='video')
    Object.assign(manifest.clip,{file:filename,duration:Number(probe.format.duration),width:v.width,height:v.height,audio:probe.streams.some(s=>s.codec_type==='audio')})
    for(const [name,time] of [['start',0.2],['middle',2],['end',3.7]])execFileSync(ffmpeg,['-hide_banner','-loglevel','error','-ss',String(time),'-i',filename,'-frames:v','1','-y',join(root,name+'.png')])
    const outcome=await post(merge,'/episodes/'+ep.id+'/merge',{storyboard_ids:[shot.id]})
    if(outcome.status===200){
      const mid=outcome.json.data.merge_id
      let m=db.select().from(schema.videoMerges).where(eq(schema.videoMerges.id,mid)).get()
      for(let i=0;i<120&&m.status==='processing';i++){await wait(500);m=db.select().from(schema.videoMerges).where(eq(schema.videoMerges.id,mid)).get()}
      manifest.export={status:m.status,file:m.mergedUrl?join(media,m.mergedUrl.replace(/^\/?static\//,'')):undefined,duration:m.duration,error:m.errorMsg?clean(m.errorMsg):undefined}
    }else manifest.export={status:'failed',error:clean(outcome.json.message)}
  }
}catch(e){manifest.error=clean(e.message);process.exitCode=1}
await save()
log('SEEDANCE_RESULT '+JSON.stringify(manifest))
if(manifest.clip?.status!=='completed')process.exitCode=1
db.$client.close()
