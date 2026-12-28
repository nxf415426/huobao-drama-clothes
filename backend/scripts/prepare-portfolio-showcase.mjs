/** Prepare isolated, credentials-free portfolio showcase from the two verified Seedance artifacts.
 * Run from backend: node --import tsx scripts/prepare-portfolio-showcase.mjs
 * Never calls a paid external model or changes the original data/huobao.sqlite3.
 */
import assert from 'node:assert/strict'
import { access, mkdir, readFile, copyFile, writeFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { createRequire } from 'node:module'
import { execFileSync } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { eq } from 'drizzle-orm'
import sharp from 'sharp'
const parent=resolve('../docs/portfolio-media')
const results=['apron','casual'].map(style=>({reference:style+'.png',clip:{duration:4.042,width:864,height:496,audio:false}}))
const destination=resolve(process.env.PORTFOLIO_SHOWCASE_DIR||'../data/portfolio-showcase')
const database=join(destination,'huobao.sqlite3')
try {await access(database); throw Error('A showcase database already exists; refusing to overwrite')}catch(e){if(e.code!=='ENOENT')throw e}
const media=join(destination,'static')
for(const name of ['references','videos'])await mkdir(join(media,name),{recursive:true})
for(const [i,style] of ['apron','casual'].entries()){
 const source=join(parent,style+'.png')
 const target=join(media,'references',style+'.png')
 await copyFile(source,target)
 await sharp(target).resize({width:240}).webp().toFile(join(media,'references',style+'_thumb.webp'))
 await copyFile(join(parent,style+'.mp4'),join(media,'videos',style+'.mp4'))
}
process.env.SQLITE_PATH=database
process.env.HUOBAO_DATA_DIR=destination
process.env.STORAGE_PATH=media
process.env.MYSQL_AUTO_IMPORT='false'
const {db,schema}=await import('../src/db/index.ts')
const {default:merge}=await import('../src/routes/merge.ts')
const ts={createdAt:new Date().toISOString(),updatedAt:new Date().toISOString()}
const d=db.insert(schema.dramas).values({title:'林雨的一天｜原创角色双造型作品集',description:'真实 Seedance 成片与离线八镜预检。此独立数据库不包含任何真实 API 密钥。',aspectRatio:'16:9',...ts}).returning().get()
const ids=[randomUUID(),randomUUID()]
const char=db.insert(schema.characters).values({dramaId:d.id,name:'林雨',role:'原创短剧角色',appearance:'深色短发、金色发夹、棕色大眼睛',imageUrl:'static/references/apron.png',costumeVariants:[{id:ids[0],name:'暖橙围裙',image_url:'static/references/apron.png'},{id:ids[1],name:'青绿开衫',image_url:'static/references/casual.png'}],...ts}).returning().get()
const bindings={S01:{[char.id]:ids[0]},S02:{[char.id]:ids[1]}}
const prior=db.insert(schema.episodes).values({dramaId:d.id,episodeNumber:1,title:'前情：医院伤情',scriptContent:'## S01 | 医院\n林雨右手骨折，医生叮嘱一周内不能负重。',...ts}).returning().get()
const current=db.insert(schema.episodes).values({dramaId:d.id,episodeNumber:2,title:'真实成片：两套造型',scriptContent:'## S01 | 小店\n林雨穿暖橙围裙，微笑抬手打招呼。\n## S02 | 街角\n林雨换上青绿开衫，微笑抬手打招呼。',sceneCostumes:bindings,resolution:'480p',...ts}).returning().get()
const demo=db.insert(schema.episodes).values({dramaId:d.id,episodeNumber:3,title:'工程验收：两场八镜（含故意错误）',scriptContent:'## S01 | 小店\n林雨穿暖橙围裙，整理柜台，向客人打招呼。\n## S02 | 医院\n次日林雨换上青绿开衫，用左手拿病历，等候复诊。',sceneCostumes:bindings,resolution:'480p',...ts}).returning().get()
for(const ep of [prior,current,demo])db.insert(schema.episodeCharacters).values({episodeId:ep.id,characterId:char.id,createdAt:ts.createdAt}).run()
const clips=db.insert(schema.storyboards).values(['apron','casual'].map((style,i)=>({episodeId:current.id,storyboardNumber:i+1,scriptSceneKey:i===0?'S01':'S02',title:i===0?'暖橙围裙｜Seedance 真实成片':'青绿开衫｜Seedance 真实成片',description:'林雨微笑抬手打招呼',videoPrompt:'@林雨 微笑抬手打招呼，保持场次绑定的服装',duration:4,videoUrl:'static/videos/'+style+'.mp4',...ts}))).returning().all()
for(const s of clips)db.insert(schema.storyboardCharacters).values({storyboardId:s.id,characterId:char.id}).run()
const drafts=db.insert(schema.storyboards).values(Array.from({length:8},(_,i)=>({episodeId:demo.id,storyboardNumber:i+1,scriptSceneKey:i<4?'S01':'S02',title:'测试镜头 '+(i+1),description:i===6?'林雨用右手提起沉重箱子（故意设置的连续性问题）':i<4?'林雨整理柜台向客人打招呼':'林雨用左手拿病历等待复诊',videoPrompt:i===7?'@图片9林雨微笑（故意设置的非法参考）':'@林雨 保持绑定造型',duration:4,...ts}))).returning().all()
for(const s of drafts)db.insert(schema.storyboardCharacters).values({storyboardId:s.id,characterId:char.id}).run()
const response=await merge.request('/episodes/'+current.id+'/merge',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({storyboard_ids:clips.map(x=>x.id)})})
assert.equal(response.status,200,await response.clone().text())
const mid=(await response.json()).data.merge_id
let merged=db.select().from(schema.videoMerges).where(eq(schema.videoMerges.id,mid)).get()
for(let n=0;n<160&&merged.status==='processing';n++){await new Promise(r=>setTimeout(r,250));merged=db.select().from(schema.videoMerges).where(eq(schema.videoMerges.id,mid)).get()}
assert.equal(merged.status,'completed',merged.errorMsg||'')
const seq=join(media,merged.mergedUrl.replace(/^\/?static\//,''))
const seqNamed=join(destination,'林雨-双造型真实成片-顺序导出.mp4')
await copyFile(seq,seqNamed)
const req=createRequire(import.meta.url), ffmpeg=req('ffmpeg-static'), ffprobe=req('ffprobe-static').path
const compare=join(destination,'林雨-双造型并排对照.mp4')
execFileSync(ffmpeg,['-hide_banner','-loglevel','error','-i',join(media,'videos','apron.mp4'),'-i',join(media,'videos','casual.mp4'),'-filter_complex','[0:v]scale=864:496:force_original_aspect_ratio=decrease,pad=864:496:(ow-iw)/2:(oh-ih)/2,setsar=1[a];[1:v]scale=864:496:force_original_aspect_ratio=decrease,pad=864:496:(ow-iw)/2:(oh-ih)/2,setsar=1[b];[a][b]hstack=inputs=2:shortest=1[out]','-map','[out]','-c:v','libx264','-pix_fmt','yuv420p','-an','-movflags','+faststart','-y',compare])
function probe(f){const j=JSON.parse(execFileSync(ffprobe,['-v','error','-show_streams','-show_format','-of','json',f],{encoding:'utf8'}));const v=j.streams.find(x=>x.codec_type==='video');return {duration:Number(j.format.duration),width:v.width,height:v.height,audio:j.streams.some(x=>x.codec_type==='audio')}}
const manifest={title:d.title,source:'Two independently generated actual Seedance clips',real_episode_id:current.id,offline_eight_shot_episode_id:demo.id,project_id:d.id,clips:results.map(r=>({reference:r.reference,duration:r.clip.duration,width:r.clip.width,height:r.clip.height,audio:r.clip.audio})),sequential:{file:seqNamed,...probe(seqNamed)},comparison:{file:compare,...probe(compare)},contains_api_credentials:db.select().from(schema.aiServiceConfigs).all().length!==0}
assert.equal(manifest.contains_api_credentials,false)
await writeFile(join(destination,'showcase.json'),JSON.stringify(manifest,null,2))
await writeFile(join(destination,'README-demo.md'),['# 作品集可演示数据','此独立目录不包含真实 API Key，保留两条真实 Seedance 视频、两个原创造型、历史伤情剧本和两场八镜测试案例。','从项目根目录运行 npm run demo:portfolio 后访问 http://127.0.0.1:5680/drama/'+d.id,'第二集包含实际生成的两个视频和通过原项目 FFmpeg 生成的合成视频；第三集含 8 个离线测试镜头、1 个故意错误的参考图引用及 1 个故意伤情冲突。','离线演示无真实模型配置，因此不会自动产生任何外部模型费用；文本历史检索可离线使用。真实付费联调结果见 docs/portfolio-acceptance.md。'].join('\n')+'\n')
db.$client.close()
console.log('PORTFOLIO_SHOWCASE '+JSON.stringify(manifest))
