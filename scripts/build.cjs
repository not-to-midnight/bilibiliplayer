// Populate the existing Electron runtime with a standalone application.
const fs=require('node:fs/promises')
const path=require('node:path')
const crypto=require('node:crypto')
const {execFileSync}=require('node:child_process')

const root=path.resolve(__dirname,'..')
const sources=['main.js','preload.js','index.html','performance.cjs','window-activity.cjs','default-cover.svg']
const sha=bytes=>crypto.createHash('sha256').update(bytes).digest('hex')

async function build(){
  await fs.access(path.join(root,'dist','electron.exe'))
  const resources=path.join(root,'dist','resources')
  const destination=path.join(resources,'app')
  // Keep the installed version intact until every new file has been written.
  const stage=await fs.mkdtemp(path.join(resources,'app-build-'))
  const previous=path.join(resources,'app.previous')
  let moved=false
  try{
    try{await fs.access(previous);throw new Error('Previous build backup exists: '+previous)}
    catch(error){if(error.code!=='ENOENT')throw error}
    try{await fs.access(path.join(resources,'app.asar'));throw new Error('app.asar exists; inspect it before replacing the packaged application')}
    catch(error){if(error.code!=='ENOENT')throw error}
    const pkg=JSON.parse(await fs.readFile(path.join(root,'package.json'),'utf8'))
    const files={}
    for(const name of sources){
      const bytes=await fs.readFile(path.join(root,name))
      await fs.writeFile(path.join(stage,name),bytes)
      files[name]={sha256:sha(bytes),bytes:bytes.length}
    }
    const runtimePackage=Buffer.from(JSON.stringify({name:pkg.name,version:pkg.version,description:pkg.description,main:pkg.main},null,2)+'\n')
    await fs.writeFile(path.join(stage,'package.json'),runtimePackage)
    files['package.json']={sha256:sha(runtimePackage),bytes:runtimePackage.length}
    let commit=null
    try{commit=execFileSync('git',['rev-parse','HEAD'],{cwd:root,encoding:'utf8',windowsHide:true}).trim()}catch{}
    const info={version:pkg.version,builtAt:new Date().toISOString(),sourceCommit:commit,files}
    await fs.writeFile(path.join(stage,'build-info.json'),JSON.stringify(info,null,2)+'\n')
    for(const [name,entry] of Object.entries(files)){
      if(sha(await fs.readFile(path.join(stage,name)))!==entry.sha256)throw new Error('Build verification failed: '+name)
    }
    try{await fs.rename(destination,previous);moved=true}catch(error){if(error.code!=='ENOENT')throw error}
    try{await fs.rename(stage,destination)}catch(error){if(moved){await fs.rename(previous,destination);moved=false}throw error}
    if(moved)await fs.rm(previous,{recursive:true})
    console.log('Built and verified '+Object.keys(files).length+' runtime files in dist/resources/app')
    console.log('Run dist/electron.exe or 启动.bat to launch the built application.')
  }finally{
    // Both paths are children of the fixed resources directory.
    await fs.rm(stage,{recursive:true,force:true})
  }
}
build().catch(error=>{console.error(error.message);process.exitCode=1})
