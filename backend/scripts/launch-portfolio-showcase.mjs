import { existsSync } from 'node:fs'
import { resolve, join } from 'node:path'
import { spawn, spawnSync } from 'node:child_process'
const root=resolve(process.env.PORTFOLIO_SHOWCASE_DIR||'../data/portfolio-showcase')
const dist=resolve('../frontend/.output/public')
if(!existsSync(join(root,'huobao.sqlite3'))){const init=spawnSync(process.execPath,['--import','tsx','scripts/prepare-portfolio-showcase.mjs'],{stdio:'inherit',windowsHide:true});if(init.status!==0)throw Error('Showcase initialization failed')}
if(!existsSync(join(dist,'index.html')))throw Error('Run npm --prefix ../frontend run generate first')
console.log('Offline showcase: http://127.0.0.1:5680 (no API credentials in this database)')
const child=spawn(process.execPath,['--import','tsx','src/index.ts'],{stdio:'inherit',windowsHide:true,env:{...process.env,SQLITE_PATH:join(root,'huobao.sqlite3'),HUOBAO_DATA_DIR:root,STORAGE_PATH:join(root,'static'),MYSQL_AUTO_IMPORT:'false',FRONTEND_DIST:dist,PORT:'5680',HOST:'127.0.0.1'}})
process.on('SIGINT',()=>child.kill())
child.on('exit',code=>{process.exitCode=code??0})
