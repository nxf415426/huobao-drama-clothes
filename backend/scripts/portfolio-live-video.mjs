/**
 * Explicitly paid, bounded portfolio video acceptance. Do NOT run in automated tests.
 * Only run after current user authorizes TWO wan3.0-video 480P 2s requests.
 * node --import tsx scripts/portfolio-live-video.mjs --confirm-two-paid
 */
import Database from 'better-sqlite3'
import { mkdir, writeFile, readFile, readdir } from 'node:fs/promises'
import { resolve, join } from 'node:path'
import { randomUUID } from 'node:crypto'
import { createRequire } from 'node:module'
import { execFileSync } from 'node:child_process'
import sharp from 'sharp'
import { eq } from 'drizzle-orm'

const resumeRun = process.argv.find(x=>x.startsWith('--resume-run='))?.split('=')[1]
const firstTaskId = process.argv.find(x=>x.startsWith('--first-task-id='))?.split('=')[1]
const resumed = !!resumeRun
if (resumed ? !process.argv.includes('--confirm-remaining-paid') : !process.argv.includes('--confirm-two-paid')) throw Error('Paid test requires explicit current approval')
if(resumed && (!/^portfolio-live-demo-[0-9TZ.-]+$/.test(resumeRun)||!firstTaskId||!/^\w{20,100}$/.test(firstTaskId))) throw Error('Invalid previously verified run or task ID')
// A prior ambiguous submission must be reconciled against the provider's task history and bill first.
const previousRuns = (await readdir(resolve('../data'),{withFileTypes:true})).filter(x=>x.isDirectory()&&x.name.startsWith('portfolio-live-demo-'))
for (const run of previousRuns) {
  let prior
  try { prior=JSON.parse(await readFile(resolve('../data',run.name,'acceptance.json'),'utf8')) } catch { continue }
  const unresolved = prior.submissions?.some(x=>x.http >= 500 && !x.provider_task_id) && prior.clips?.some(x=>!x.provider_task_id)
  if (unresolved && run.name!==resumeRun && !process.argv.includes('--reviewed-previous='+run.name)) throw Error('Previous paid submission is uncertain: '+run.name+'. Verify upstream records and billing before explicitly acknowledging this run.')
}
const original = new Database('../data/huobao.sqlite3', { readonly: true, fileMustExist: true })
const cfg = original.prepare("select * from ai_service_configs where service_type='video' and provider='aliyun' and is_active=1 order by priority desc limit 1").get()
original.close()
if (!cfg?.api_key || cfg.base_url.replace(/\/+$/,'') !== 'https://api.firemux.cn/qwen') throw Error('Expected configured Firemux Wan video provider')
const secret = cfg.api_key
const root = resumed ? resolve('../data',resumeRun) : resolve('../data/portfolio-live-demo-' + new Date().toISOString().replace(/[:.]/g,'-'))
let prior = null
if(resumed){
  prior=JSON.parse(await readFile(join(root,'acceptance.json'),'utf8'))
  if(prior.submissions?.length!==1||prior.submissions[0].reference!=='apron.png'||prior.clips?.length!==1||prior.clips[0].status!=='failed')throw Error('Previous submission state does not authorize a remaining clip')
  const queryUrl='https://api.firemux.cn/qwen/api/v1/tasks/'+encodeURIComponent(firstTaskId)
  const query=await fetch(queryUrl,{method:'GET',headers:{Authorization:'Bearer '+secret},signal:AbortSignal.timeout(30000)})
  const payload=await query.json()
  if(!query.ok||payload.output?.task_status!=='FAILED')throw Error('Previous task is not confirmed FAILED; stop without any new submission')
  prior.submissions[0].provider_task_id=firstTaskId
  prior.submissions[0].resolved_status='FAILED'
  prior.clips[0].provider_task_id=firstTaskId
  prior.first_task_status_checked_at=new Date().toISOString()
  await writeFile(join(root,'acceptance.json'),JSON.stringify(prior,null,2))
}
const media = join(root,'static')
await mkdir(join(media,'references'),{recursive:true})
process.env.SQLITE_PATH=':memory:'
process.env.HUOBAO_DATA_DIR=root
process.env.STORAGE_PATH=media
process.env.MYSQL_AUTO_IMPORT='false'

const reportLog=console.log.bind(console)
const clean=value => String(value??'').split(secret).join('[REDACTED]').replace(/https?:\/\/[^\s"']+/g,'[URL]').replace(/Bearer\s+\S+/gi,'Bearer [REDACTED]').slice(0,350)
for(const k of ['log','info','debug','warn','error']) console[k]=()=>{}
const req=createRequire(import.meta.url)
const ffprobe=req('ffprobe-static').path
const ffmpeg=req('ffmpeg-static')
const imageRect=(outfit)=>{
 const apron=outfit==='apron'
 const top=apron?'#fff4d6':'#78b8b3'
 const secondary=apron?'#d98c35':'#e8f4ee'
 const outfitSvg=apron?
 '<path d="M276 472 L492 472 L514 704 L254 704Z" fill="#f2dea9"/><path d="M318 451 L339 451 L339 523 L318 523Z M429 451 L450 451 L450 523 L429 523Z" fill="#b96728"/><rect x="302" y="510" width="164" height="186" rx="14" fill="#d98c35"/><path d="M302 566 L466 566" stroke="#b96e2d" stroke-width="4"/><rect x="348" y="601" width="72" height="54" rx="10" fill="#efb057"/><path d="M351 602 L417 602" stroke="#a85f24" stroke-width="3"/>':
 '<path d="M318 452 L384 522 L450 452 L490 482 L497 710 L271 710 L278 482Z" fill="#78b8b3"/><path d="M322 461 L384 522 L445 461 L437 710 L332 710Z" fill="#edf7f1"/><path d="M323 469 L343 496 L328 710 M445 469 L425 496 L440 710" stroke="#386e73" stroke-width="5" fill="none"/><circle cx="328" cy="559" r="5" fill="#f0ddae"/><circle cx="328" cy="601" r="5" fill="#f0ddae"/><circle cx="328" cy="643" r="5" fill="#f0ddae"/>'
 return '<svg xmlns="http://www.w3.org/2000/svg" width="768" height="1024" viewBox="0 0 768 1024">'+
 '<defs><linearGradient id="bg" x1="0" y1="0" x2="1" y2="1"><stop stop-color="#f7f2e9"/><stop offset="1" stop-color="#dfece8"/></linearGradient><linearGradient id="hair" x1="0" y1="0" x2="1" y2="1"><stop stop-color="#453343"/><stop offset="1" stop-color="#211f33"/></linearGradient><clipPath id="frame"><rect x="30" y="30" width="708" height="964" rx="50"/></clipPath></defs>'+
 '<rect width="768" height="1024" fill="#f6f3ed"/><g clip-path="url(#frame)"><rect width="768" height="1024" fill="url(#bg)"/><circle cx="384" cy="368" r="260" fill="#fff" opacity=".65"/><path d="M0 826Q250 754 768 822V1024H0Z" fill="#cedbd5"/><ellipse cx="384" cy="960" rx="175" ry="32" fill="#91a49d" opacity=".4"/>'+
 '<path d="M289 674 L479 674 L502 897 L430 928 L384 831 L338 928 L266 897Z" fill="#414d62" stroke="#293544" stroke-width="5"/><path d="M266 897 L338 928 L330 955 L242 955 Q227 944 250 928Z M502 897 L430 928 L438 955 L526 955 Q541 944 518 928Z" fill="#e8d8bb" stroke="#473d45" stroke-width="5"/>'+
 '<path d="M283 472 Q222 482 202 568 L187 678 Q184 713 213 720 Q244 720 251 688 L277 598 M485 472 Q546 482 566 568 L581 678 Q584 713 555 720 Q524 720 517 688 L491 598" fill="'+top+'" stroke="#31414c" stroke-width="5" stroke-linejoin="round"/><path d="M190 679 Q175 708 192 737 Q215 754 237 725 L248 692 M578 679 Q593 708 576 737 Q553 754 531 725 L520 692" fill="#f0ba9e" stroke="#65484c" stroke-width="4"/>'+
 '<path d="M329 408 L439 408 L451 466 Q384 507 317 466Z" fill="#efb59a" stroke="#65484c" stroke-width="4"/>'+outfitSvg+
 '<path d="M252 312 Q205 184 260 113 Q311 50 386 68 Q487 45 532 146 Q567 225 518 338 L519 405 Q500 467 451 474 L300 468 Q249 454 245 413Z" fill="url(#hair)" stroke="#282639" stroke-width="5"/>'+
 '<ellipse cx="273" cy="300" rx="26" ry="38" fill="#e9ae93" stroke="#65484c" stroke-width="4"/><ellipse cx="495" cy="300" rx="26" ry="38" fill="#e9ae93" stroke="#65484c" stroke-width="4"/>'+
 '<path d="M284 172 Q383 108 484 172 L493 292 Q485 381 432 418 Q384 445 336 418 Q283 381 275 292Z" fill="#f8c9ad" stroke="#65484c" stroke-width="5"/>'+
 '<path d="M271 237 Q248 161 285 114 Q327 73 385 89 Q454 73 503 138 Q530 168 505 266 Q489 222 457 187 Q427 198 390 160 Q340 211 271 237Z" fill="url(#hair)" stroke="#282639" stroke-width="5"/>'+
 '<path d="M302 159 Q353 102 387 110 M412 110 Q462 110 488 152" fill="none" stroke="#816576" stroke-width="8" stroke-linecap="round" opacity=".75"/>'+
 '<path d="M298 254 Q324 245 348 255 M420 255 Q444 245 470 254" fill="none" stroke="#67494e" stroke-width="5" stroke-linecap="round"/>'+
 '<ellipse cx="330" cy="286" rx="17" ry="23" fill="#4a3943"/><ellipse cx="438" cy="286" rx="17" ry="23" fill="#4a3943"/><circle cx="335" cy="279" r="6" fill="#fffaf1"/><circle cx="443" cy="279" r="6" fill="#fffaf1"/>'+
 '<path d="M383 298 L374 326 Q384 332 394 326" fill="none" stroke="#bc806f" stroke-width="3" stroke-linecap="round"/><path d="M361 356 Q384 369 407 356" fill="none" stroke="#965b64" stroke-width="5" stroke-linecap="round"/><ellipse cx="306" cy="330" rx="23" ry="11" fill="#ee9f98" opacity=".45"/><ellipse cx="462" cy="330" rx="23" ry="11" fill="#ee9f98" opacity=".45"/>'+
 '<circle cx="269" cy="336" r="8" fill="#f3c765" stroke="#785d3c" stroke-width="2"/><circle cx="499" cy="336" r="8" fill="#f3c765" stroke="#785d3c" stroke-width="2"/><path d="M466 196L492 215M461 211L484 229" stroke="#f0c16a" stroke-width="5" stroke-linecap="round"/>'+
 '<path d="M73 77h90M73 77v90M695 947h-90M695 947v-90" stroke="#afc6bc" stroke-width="4" fill="none" stroke-linecap="round"/></g></svg>'
}
for (const style of resumed ? [] : ['apron','casual']) {
 const svg=imageRect(style)
 await writeFile(join(media,'references',style+'.svg'),svg)
 await sharp(Buffer.from(svg)).png().toFile(join(media,'references',style+'.png'))
}
const realFetch=globalThis.fetch
const posts=prior?.submissions||[]
const taskIds=new Set()
const downloads=new Set()
const usage=prior?.usage||[]
let currentExpected=0
globalThis.fetch=async(input,init={})=>{
 const u=new URL(typeof input==='string'||input instanceof URL?input:input.url)
 const method=(init.method||input?.method||'GET').toUpperCase()
 if(method==='POST'){
   if(u.origin!=='https://api.firemux.cn'||!u.pathname.endsWith('/services/aigc/video-generation/video-synthesis'))throw Error('Blocked unapproved POST')
   const body=typeof init.body==='string'?JSON.parse(init.body):null
   if(posts.length>=2||posts.length!==currentExpected||body?.model!=='wan3.0-video'||body?.parameters?.resolution!=='480P'||body?.parameters?.duration!==2||body?.parameters?.audio!==false||body?.input?.media?.length!==1||body?.input?.media?.[0]?.type!=='reference_image')throw Error('Blocked request outside approved budget or specification')
   const img=body.input.media[0].url
   const expected=await readFile(join(media,'references',posts.length===0?'apron.png':'casual.png'))
   if(!img.endsWith(expected.toString('base64')))throw Error('Wrong reference image; blocked before paid submission')
   posts.push({index:posts.length+1,model:body.model,duration:2,resolution:'480P',audio:false,reference:posts.length===0?'apron.png':'casual.png'})
   await save()
   reportLog('Submitting approved video '+posts.length+'/2')
 } else if(method==='GET'){
   if(u.origin==='https://api.firemux.cn' && /\/tasks\/[^/]+$/.test(u.pathname)) {
     if(!taskIds.has(decodeURIComponent(u.pathname.split('/').at(-1)))) throw Error('Unapproved task polling')
   } else if(!downloads.has(u.href)) throw Error('Blocked unrelated download')
 } else throw Error('Blocked unexpected request')
 const res=await realFetch(input,{...init,signal:AbortSignal.any([AbortSignal.timeout(90000),...(init.signal?[init.signal]:[])])})
 if(u.origin==='https://api.firemux.cn') {
   try {
     const j=await res.clone().json()
     if(method==='POST'){posts.at(-1).http=res.status;posts.at(-1).error=!res.ok?clean(j.message||j.error?.message||j.code):undefined}
     if(j.output?.task_id){taskIds.add(String(j.output.task_id));if(method==='POST'){posts.at(-1).provider_task_id=String(j.output.task_id);await save()}}
     if(j.output?.video_url)downloads.add(j.output.video_url)
     if(j.output?.results)for(const x of j.output.results){if(x.url)downloads.add(x.url);if(x.video_url)downloads.add(x.video_url)}
     if(j.usage)usage.push(j.usage)
   } catch {}
 }
 return res
}
const {db,schema}=await import('../src/db/index.ts')
const {default:tasks}=await import('../src/routes/tasks.ts')
const {default:merge}=await import('../src/routes/merge.ts')
const ts={createdAt:new Date().toISOString(),updatedAt:new Date().toISOString()}
const config=db.insert(schema.aiServiceConfigs).values({name:'isolated-live-video',serviceType:'video',provider:'aliyun',baseUrl:cfg.base_url,apiKey:secret,model:'["wan3.0-video"]',isActive:true,...ts}).returning().get()
const d=db.insert(schema.dramas).values({title:'原创作品集 · 林雨的一天',aspectRatio:'16:9',...ts}).returning().get()
const ids=[randomUUID(),randomUUID()]
const c=db.insert(schema.characters).values({dramaId:d.id,name:'林雨',imageUrl:'static/references/apron.png',costumeVariants:[{id:ids[0],name:'暖橙围裙',image_url:'static/references/apron.png'},{id:ids[1],name:'青绿开衫',image_url:'static/references/casual.png'}],...ts}).returning().get()
const ep=db.insert(schema.episodes).values({dramaId:d.id,episodeNumber:1,title:'同一角色两场换装',scriptContent:'## S01 | 小店\n林雨穿暖橙围裙，轻轻抬手打招呼。\n## S02 | 街角\n林雨换上青绿开衫，轻轻抬手打招呼。',sceneCostumes:{S01:{[c.id]:ids[0]},S02:{[c.id]:ids[1]}},resolution:'480p',videoConfigId:config.id,...ts}).returning().get()
db.insert(schema.episodeCharacters).values({episodeId:ep.id,characterId:c.id,createdAt:ts.createdAt}).run()
const rows=db.insert(schema.storyboards).values(['apron','casual'].map((style,i)=>({episodeId:ep.id,storyboardNumber:i+1,scriptSceneKey:i===0?'S01':'S02',title:i===0?'暖橙围裙':'青绿开衫',description:'林雨轻轻抬手打招呼',videoPrompt:'@林雨轻轻抬手打招呼',duration:2,...ts}))).returning().all()
db.insert(schema.storyboardCharacters).values(rows.map(s=>({storyboardId:s.id,characterId:c.id}))).run()
const post=async(app,path,body)=>{const res=await app.request(path,{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(body)});return {status:res.status,json:await res.json()}}
const wait=ms=>new Promise(r=>setTimeout(r,ms))
const manifest=prior?{...prior,root,submissions:posts,clips:prior.clips,usage,prior_error:prior.error,error:undefined}:{created_at:new Date().toISOString(),original_subject:'林雨（原创矢量角色）',estimate_usd:0.20,provider:'Firemux / Wan 3.0',root,submissions:posts,clips:[],usage}
const save=async()=>writeFile(join(root,'acceptance.json'),JSON.stringify(manifest,null,2))
const getTask=id=>db.select().from(schema.sysTask).where(eq(schema.sysTask.id,id)).get()
try{
 const bodies=rows.map((s,i)=>({type:'video',storyboard_id:s.id,drama_id:d.id,model:'wan3.0-video',config_id:config.id,
   prompt:'@图片1 林雨，以参考图中的原创扁平动画角色为唯一人物，保持相同脸型、短发与发夹，严格保留参考图的'+(i===0?'暖橙围裙':'青绿色开衫')+'。纯色柔和背景，固定中景，角色轻轻抬手微笑打招呼，2秒连续动作，不切镜，不变装，无声，无音乐，无台词。',
   reference_image_urls:['static/references/'+(i===0?'apron':'casual')+'.png'],duration:2,resolution:'480p',aspect_ratio:'16:9',generate_audio:false,prompt_extend:false,watermark:false}))
 const preflight=await post(tasks,'/video-preflight',{shots:bodies})
 if(preflight.status!==200||preflight.json.data?.some(x=>x.error))throw Error('Local preflight failed')
 manifest.preflight='passed'
 const taskList=[]
 for(let i=resumed?1:0;i<2;i++){
   currentExpected=i
   const response=await post(tasks,'/',bodies[i])
   if(response.status!==200&&response.status!==201){manifest.error=clean(response.json.message||'task enqueue failed');await save();break}
   const taskId=response.json.data?.id??response.json.data?.task_id
   if(!Number.isSafeInteger(taskId))throw Error('Unexpected local task response')
   taskList.push({local_id:taskId,style:i===0?'apron':'casual'})
   await save()
   // Do not submit clip 2 until clip 1 has a confirmed provider task ID.
   const until=Date.now()+45000
   let row=getTask(taskId)
   while(Date.now()<until&&!row?.taskId&&row?.status==='processing'){await wait(300);row=getTask(taskId)}
   if(!row?.taskId){manifest.error=clean(row?.errorMsg||'No confirmed upstream task ID; no further submissions');await save();break}
   reportLog('Provider accepted video '+(i+1)+'; starting delivery polling')
 }
 const end=Date.now()+12*60*1000
 let lastReport=0
 while(Date.now()<end && taskList.some(x=>getTask(x.local_id)?.status==='processing')){
   if(Date.now()-lastReport>30000){lastReport=Date.now();reportLog('Delivery status: '+taskList.map(x=>x.style+' '+getTask(x.local_id)?.status).join(', '))}
   await wait(1500)
 }
 for(const task of taskList){
   const row=getTask(task.local_id)
   const clip={style:task.style,status:row.status,provider_task_id:row.taskId,error:row.status==='completed'?undefined:clean(row.errorMsg)}
   if(row.status==='completed'&&row.localPath){
     let path=join(media,row.localPath.replace(/^\/?static\//,''))
     const probe=JSON.parse(execFileSync(ffprobe,['-v','error','-show_streams','-show_format','-of','json',path],{encoding:'utf8'}))
     if(probe.streams.some(s=>s.codec_type==='audio')){
       const silent=join(media,'videos',task.style+'-silent.mp4')
       execFileSync(ffmpeg,['-hide_banner','-loglevel','error','-i',path,'-map','0:v:0','-c:v','copy','-an','-y',silent])
       path=silent;db.update(schema.storyboards).set({videoUrl:'static/videos/'+task.style+'-silent.mp4'}).where(eq(schema.storyboards.id,rows[task.style==='apron'?0:1].id)).run()
     }
     const verified=JSON.parse(execFileSync(ffprobe,['-v','error','-show_streams','-show_format','-of','json',path],{encoding:'utf8'}))
     const v=verified.streams.find(s=>s.codec_type==='video')
     clip.file=path;clip.duration=Number(verified.format.duration);clip.width=v.width;clip.height=v.height;clip.audio=verified.streams.some(s=>s.codec_type==='audio')
     const still=join(media,'references',task.style+'-frame.png')
     execFileSync(ffmpeg,['-hide_banner','-loglevel','error','-ss','0.8','-i',path,'-frames:v','1','-y',still])
     clip.frame=still
   }
   manifest.clips.push(clip)
 }
 if(manifest.clips.length===2&&manifest.clips.every(x=>x.status==='completed')){
   const result=await post(merge,'/episodes/'+ep.id+'/merge',{storyboard_ids:rows.map(x=>x.id)})
   if(result.status===200){const id=result.json.data.merge_id;let row=db.select().from(schema.videoMerges).where(eq(schema.videoMerges.id,id)).get();for(let n=0;n<120&&row.status==='processing';n++){await wait(500);row=db.select().from(schema.videoMerges).where(eq(schema.videoMerges.id,id)).get()}
     manifest.export={status:row.status,file:row.mergedUrl?join(media,row.mergedUrl.replace(/^\/?static\//,'')):undefined,duration:row.duration,error:row.errorMsg?clean(row.errorMsg):undefined}
   }else manifest.export={status:'failed',error:clean(result.json.message)}
 }
}catch(e){manifest.error=clean(e.message);process.exitCode=1}
await save()
reportLog('LIVE_VIDEO_RESULT '+JSON.stringify(manifest))
if(manifest.clips.length!==2||manifest.clips.some(x=>x.status!=='completed'))process.exitCode=1
db.$client.close()
