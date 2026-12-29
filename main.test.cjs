const test=require('node:test')
const assert=require('node:assert/strict')
const fs=require('node:fs/promises')
const syncfs=require('node:fs')
const path=require('node:path')
const vm=require('node:vm')
const {createRequire}=require('node:module')

async function mainFixture(data,fetchImpl){
  const dir=await fs.mkdtemp(path.join(__dirname,'test-main-'))
  const file=path.join(dir,'bili-music-data.json')
  await fs.writeFile(file,JSON.stringify(data))
  const handlers=new Map(),events=new Map()
  const electron={
    app:{getPath:()=>dir,whenReady:()=>({then(){}}),on:(name,fn)=>events.set(name,fn)},
    ipcMain:{handle:(name,fn)=>handlers.set(name,fn)},shell:{openExternal:()=>{}},session:{},Menu:{},BrowserWindow:class{},
  }
  const localRequire=createRequire(path.join(__dirname,'main.js'))
  const context=vm.createContext({require:name=>name==='electron'?electron:localRequire(name),console,
    __dirname,fetch:fetchImpl,AbortSignal,URL,setTimeout,clearTimeout,process})
  vm.runInContext(syncfs.readFileSync(path.join(__dirname,'main.js'),'utf8'),context)
  return {dir,file,handlers,events,invoke:(name,...args)=>handlers.get(name)({},...args),cleanup:()=>fs.rm(dir,{recursive:true,force:true})}
}
const seed=()=>({cookie:'',mid:'',activeId:'a',mvList:[],playlists:[{id:'a',name:'Keep',songs:[{cid:1}],count:1}]})
test('main IPC loads existing library, changes selection durably, and never accepts stale renderer library overwrites',async()=>{
  const m=await mainFixture(seed(),()=>{throw new Error('No network')})
  try{
    assert.equal((await m.invoke('get-data')).playlists.length,1)
    assert.equal((await m.invoke('get-data')).playlists[0].songs,undefined)
    assert.equal((await m.invoke('get-playlist','a')).length,1)
    await m.invoke('save-data',{cookie:'stale-cookie',playlists:[],mvList:[],activeId:'b'})
    const saved=JSON.parse(await fs.readFile(m.file,'utf8'))
    assert.equal(saved.activeId,'b');assert.equal(saved.cookie,'');assert.equal(saved.playlists.length,1)
    await m.invoke('add-mv',{bvid:'BV1',cid:8})
    await m.invoke('set-active','a')
    assert.equal(JSON.parse(await fs.readFile(m.file,'utf8')).mvList.length,1)
  }finally{await m.cleanup()}
})
test('main IPC audio and video modes are distinct; changing login invalidates cached URLs',async()=>{
  let requests=[]
  const m=await mainFixture(seed(),async(url,options)=>{
    requests.push({url,cookie:options.headers.Cookie})
    return {ok:true,json:async()=>({code:0,data:url.includes('fnval=16')?{dash:{audio:[{codecs:'mp4a.40.2',baseUrl:'https://test.invalid/audio'}]}}:{durl:[{url:'https://test.invalid/video'}]}})}
  })
  try{
    const audio=await m.invoke('play-url',{bvid:'BV1',cid:8,mode:'audio'})
    assert.equal(audio.audioOnly,true)
    await m.invoke('play-url',{bvid:'BV1',cid:8,mode:'audio'});assert.equal(requests.length,1)
    const video=await m.invoke('play-url',{bvid:'BV1',cid:8,mode:'video'})
    assert.equal(video.audioOnly,false)
    await m.invoke('set-cookie','fixture-cookie')
    await m.invoke('play-url',{bvid:'BV1',cid:8,mode:'audio'})
    assert.equal(requests.length,3);assert.equal(requests.at(-1).cookie,'fixture-cookie')
  }finally{await m.cleanup()}
})
test('folder import keeps multipage videos as one collection with parts and preserves order',async()=>{
  let active=0,peak=0
  const m=await mainFixture(seed(),async url=>{
    if(url.includes('resource/list'))return {ok:true,json:async()=>({code:0,data:{medias:Array.from({length:6},(_,i)=>({bvid:'BV'+i,title:'Video '+i,owner:{name:'Artist'}}))}})}
    active++;peak=Math.max(peak,active);await new Promise(r=>setTimeout(r,5));active--
    const id=Number(new URL(url).searchParams.get('bvid').slice(2))
    return {ok:true,json:async()=>({code:0,data:{title:'Video '+id,cid:id*10,pages:[{cid:id*10,page:1,part:'First'},{cid:id*10+1,page:2,part:'Second'}]}})}
  })
  try{
    const importing=m.invoke('import-folder',{id:4,title:'Imported'})
    await m.invoke('add-mv',{bvid:'Other',cid:9})
    await m.invoke('set-active','4')
    const pl=await importing
    assert.equal(pl.songs.length,6)
    assert.equal(pl.songs[0].parts.length,2);assert.equal(pl.songs[0].parts[1].cid,1)
    assert.equal(pl.songs[1].bvid,'BV1');assert.equal(pl.songs[1].parts[0].cid,10);assert.equal(pl.songs[1].parts[1].cid,11)
    assert.equal(peak,3)
    const data=JSON.parse(await fs.readFile(m.file,'utf8'))
    assert.equal(data.activeId,'4');assert.equal(data.mvList.length,1);assert.equal(data.playlists.length,2)
  }finally{await m.cleanup()}
})
