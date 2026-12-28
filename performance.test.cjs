const test=require('node:test')
const assert=require('node:assert/strict')
const fs=require('node:fs/promises')
const path=require('node:path')
const {DataStore,PlaybackResolver,mapLimit}=require('./performance.cjs')
const {renderer}=require('./renderer-harness.cjs')
const {EventEmitter}=require('node:events')
const {trackWindowActivity}=require('./window-activity.cjs')
const library=(count=10000)=>({cookie:'',mid:'',activeId:'large',mvList:[],playlists:[{id:'large',name:'Large',count,songs:Array.from({length:count},(_,i)=>({bvid:'BV'+Math.floor(i/2),cid:i+1,title:'Song '+i,author:'Artist '+(i%100),cover:'',duration:180}))}]})
const source=path.join(__dirname,'index.html')
const setup=async count=>{const r=renderer(source,library(count));await r.ready();return r}

test('switching windows stops UI writes while audio and end-of-track playback continue',async()=>{
  const r=await setup(3)
  await r.eval('play(0)')
  const audio=r.nodes.get('audio'),before=r.nodes.get('seekFill').style.width
  r.setWindowActive(false)
  assert.equal(r.nodes.get('body').classList.contains('window-inactive'),true)
  assert.equal(audio.paused,false)
  audio.duration=180;audio.currentTime=63;audio.ontimeupdate()
  assert.equal(r.nodes.get('seekFill').style.width,before)
  await r.eval('next(true)')
  assert.equal(r.eval('current'),1);assert.equal(r.nodes.get('audio').paused,false)
  audio.duration=180;audio.currentTime=72
  r.setWindowActive(true)
  assert.equal(r.nodes.get('body').classList.contains('window-inactive'),false)
  assert.equal(r.nodes.get('cur').textContent,'1:12')
  assert.equal(r.nodes.get('seekFill').style.width,'40%')
  assert.equal(r.stats().pendingFrames,0)
})

test('background resize work is deferred and media controls remain usable',async()=>{
  const r=await setup(300)
  await r.eval('play(0)')
  r.eval('scheduleRows()')
  assert.equal(r.stats().pendingFrames,1)
  r.setWindowActive(false)
  assert.equal(r.stats().pendingFrames,0)
  const created=r.stats().createdRows
  r.nodes.get('listScroller').scrollTop=15000
  r.eval('scheduleRows();scheduleRows()')
  assert.equal(r.stats().pendingFrames,0)
  assert.equal(r.stats().createdRows,created)
  r.nodes.get('volumeToggle').onclick()
  assert.equal(r.nodes.get('audio').volume,0)
  r.setWindowActive(true)
  assert.ok(Number(r.nodes.get('songList').children[0].dataset.index)>200)
  assert.equal(r.stats().pendingFrames,0)
})

test('visibility alone cannot reactivate a blurred window',async()=>{
  const r=await setup(1)
  r.setWindowActive(false)
  r.eval('document.hidden=true;refreshWindowActivity();document.hidden=false;refreshWindowActivity()')
  assert.equal(r.nodes.get('body').classList.contains('window-inactive'),true)
  r.setWindowActive(true)
  assert.equal(r.nodes.get('body').classList.contains('window-inactive'),false)
})

test('native window activity includes blur, checks actual focus on restore, and initializes reloads',()=>{
  const win=new EventEmitter(),wc=new EventEmitter(),sent=[]
  const state={visible:true,minimized:false,focused:true,destroyed:false}
  win.webContents=wc;wc.send=(name,value)=>sent.push({name,value})
  win.isDestroyed=wc.isDestroyed=()=>state.destroyed
  win.isVisible=()=>state.visible;win.isMinimized=()=>state.minimized;win.isFocused=()=>state.focused
  trackWindowActivity(win)
  wc.emit('did-finish-load');assert.equal(sent.at(-1).value,true)
  state.focused=false;win.emit('blur');assert.equal(sent.at(-1).value,false)
  const count=sent.length;win.emit('restore');assert.equal(sent.length,count)
  wc.emit('did-finish-load');assert.equal(sent.length,count+1);assert.equal(sent.at(-1).value,false)
  state.focused=true;win.emit('focus');assert.equal(sent.at(-1).value,true)
  state.minimized=true;win.emit('minimize');assert.equal(sent.at(-1).value,false)
  state.minimized=false;state.focused=false;win.emit('restore');assert.equal(sent.at(-1).value,false)
  state.destroyed=true;state.focused=true;win.emit('focus');assert.equal(sent.at(-1).value,false)
})

test('10,000-song startup renders a bounded viewport, loads data once and has no recurring frame loop',async()=>{
  const r=await setup()
  assert.equal(r.stats().reads,1)
  assert.ok(r.stats().visibleRows<=30)
  assert.equal(r.eval('queue.length'),10000)
  assert.equal(r.stats().pendingFrames,0)
  assert.equal(r.stats().saved,0)
})
test('pausing and updating playback does not recreate any song row',async()=>{
  const r=await setup(),created=r.stats().createdRows
  r.eval('current=3;playing=true;updateSongState();playing=false;updateSongState()')
  assert.equal(r.stats().createdRows,created)
  assert.equal(r.nodes.get('songList').children[3].classList.contains('playing'),true)
})
test('scrolling to the bottom and resizing shows the last track with bounded nodes',async()=>{
  const r=await setup()
  r.nodes.get('listScroller').scrollTop=599500
  r.eval('scheduleRows();scheduleRows()')
  assert.equal(r.stats().pendingFrames,1)
  r.flushFrames()
  const rows=r.nodes.get('songList').children
  assert.ok(rows.length<=30)
  assert.equal(Number(rows.at(-1).dataset.index),9999)
  assert.equal(r.stats().pendingFrames,0)
})
test('filtered results retain the exact multipage queue index and click uses that part',async()=>{
  const r=await setup(30)
  r.nodes.get('search').value='song 1'
  r.eval('invalidateRows();renderList()')
  assert.equal(r.eval('filtered().length'),11)
  assert.equal(r.nodes.get('songList').children[0].dataset.index,1)
  await r.eval('play(1)')
  assert.equal(r.calls[0].cid,2)
  assert.equal(r.calls[0].mode,'audio')
})
test('switching playlists ignores stale lazy-load responses and retains metadata only',async()=>{
  const r=await setup(2),pending=[]
  assert.equal(r.eval('data.playlists[0].songs'),undefined)
  r.eval("data.playlists.push({id:'b',name:'Second',count:1})")
  r.api.getPlaylist=id=>new Promise(resolve=>pending.push({id,resolve}))
  const first=r.eval("selectActive('large')"),second=r.eval("selectActive('b')")
  pending[1].resolve([{bvid:'second',cid:90,title:'Second',author:'',duration:1}]);await second
  pending[0].resolve([{bvid:'stale',cid:80,title:'Stale',author:'',duration:1}]);await first
  assert.equal(r.eval('queue[0].cid'),90)
  assert.equal(r.eval('data.activeId'),'b')
})
test('search returning no rows clears the viewport and keeps the original queue',async()=>{
  const r=await setup(30)
  r.nodes.get('search').value='missing query'
  r.eval('invalidateRows();renderList()')
  assert.equal(r.stats().visibleRows,0)
  assert.equal(r.eval('queue.length'),30)
})
test('rapid song changes ignore stale URL responses',async()=>{
  const r=await setup(5),pending=[]
  r.api.playUrl=(b,c,mode)=>new Promise(resolve=>pending.push({resolve,c,mode}))
  const first=r.eval('play(0)'),second=r.eval('play(1)')
  pending[1].resolve({url:'https://test.invalid/new'});await second
  pending[0].resolve({url:'https://test.invalid/stale'});await first
  assert.equal(r.nodes.get('audio').src,'https://test.invalid/new')
  assert.equal(r.eval('current'),1)
})
test('MV uses video mode, releases its media on close and keeps ordinary music mutually exclusive',async()=>{
  const r=await setup(5)
  await r.eval('play(0)')
  await r.eval('openMV(queue[1])')
  assert.equal(r.calls.at(-1).mode,'video')
  assert.equal(r.nodes.get('audio').paused,true)
  r.nodes.get('mvClose').onclick()
  assert.equal(r.nodes.get('mvVideo').src,'')
  assert.equal(r.nodes.get('mvVideo').loaded,true)
})
test('unsupported audio-only media falls back to original progressive playback',async()=>{
  const r=await setup(2),media=r.nodes.get('audio')
  let attempts=0
  media.play=async()=>{if(attempts++===0)throw new Error('Unsupported codec');media.paused=false}
  r.api.playUrl=async(b,c,mode)=>{r.calls.push({bvid:b,cid:c,mode});return {url:'https://test.invalid/'+mode,audioOnly:mode==='audio'}}
  await r.eval('play(0)')
  assert.deepEqual(r.calls.map(c=>c.mode),['audio','video'])
  assert.equal(media.src,'https://test.invalid/video')
  assert.equal(r.eval('playing'),true)
})
test('closing MV during URL resolution cannot reopen it',async()=>{
  const r=await setup(5)
  const pendingRequests=[]
  r.api.playUrl=()=>new Promise(resolve=>{pendingRequests.push(resolve)})
  const pending=r.eval('openMV(queue[0],true)')
  r.nodes.get('mvClose').onclick()
  pendingRequests[0]({url:'https://test.invalid/stale'})
  pendingRequests[1]({url:'https://test.invalid/audio'})
  await pending
  assert.equal(r.nodes.get('mvWrap').classList.contains('show'),false)
})
test('play-next queues a song without changing order or autoplaying',async()=>{
  const r=await setup(10)
  r.eval('current=0;ctxSong=queue[4];playing=false')
  r.nodes.get('ctxPlayNext').onclick({stopPropagation(){}})
  await r.ready()
  assert.equal(r.eval('nextUp'),4)
  assert.equal(r.eval('current'),0)
  assert.equal(r.eval('queue[1].cid'),2)
  r.eval('next()')
  await r.ready()
  assert.equal(r.eval('current'),4)
  assert.equal(r.eval('nextUp'),-1)
})
test('renderer escapes remote titles and cover attributes',async()=>{
  const r=await setup(1)
  assert.equal(r.eval(`esc('<img x="&">')`),'&lt;img x=&quot;&amp;&quot;&gt;')
})
test('audio resolver deduplicates concurrent requests, reuses short cache and separates video',async()=>{
  let calls=0,time=1000
  const resolve=new PlaybackResolver(async url=>{calls++;return url.includes('fnval=16')?{dash:{audio:[{codecs:'mp4a.40.2',bandwidth:192000,baseUrl:'https://test.invalid/audio'}]}}:{durl:[{url:'https://test.invalid/video'}]}},{now:()=>time})
  const values=await Promise.all([resolve.resolve('BV1',2,'','audio'),resolve.resolve('BV1',2,'','audio')])
  assert.equal(calls,1);assert.equal(values[0].audioOnly,true)
  await resolve.resolve('BV1',2,'','audio');assert.equal(calls,1)
  assert.equal((await resolve.resolve('BV1',2,'','video')).audioOnly,false);assert.equal(calls,2)
  time+=61000;await resolve.resolve('BV1',2,'','audio');assert.equal(calls,3)
  resolve.clear();await resolve.resolve('BV1',2,'','audio');assert.equal(calls,4)
})
test('audio fallback handles absent DASH, unavailable DASH and snake_case stream fields',async()=>{
  for(const unavailable of [false,true]){
    const resolve=new PlaybackResolver(async url=>{if(url.includes('fnval=16')){if(unavailable)throw new Error('DASH unavailable');return {}}return {durl:[{url:'https://test.invalid/fallback'}]}})
    const result=await resolve.resolve('BV1',1,'','audio')
    assert.equal(result.audioOnly,false)
  }
  const resolve=new PlaybackResolver(async()=>({dash:{audio:[{codecs:'mp4a.40.2',base_url:'https://test.invalid/a',backup_url:['https://test.invalid/b']}]}}))
  assert.deepEqual((await resolve.resolve('BV',1,'','audio')).backup,['https://test.invalid/b'])
})
test('signed URL deadline is respected and audio cache is bounded',async()=>{
  let time=0,calls=0
  const resolve=new PlaybackResolver(async()=>{calls++;return {durl:[{url:'https://test.invalid/v?deadline=40'}]}},{now:()=>time,capacity:2})
  await resolve.resolve('a',1,'');time=11000;await resolve.resolve('a',1,'');assert.equal(calls,2)
  time=0
  await resolve.resolve('b',1,'');await resolve.resolve('c',1,'');assert.equal(resolve.cache.size,2)
})
test('bounded import concurrency preserves original ordering',async()=>{
  let active=0,peak=0
  const result=await mapLimit([0,1,2,3,4,5,6],3,async n=>{active++;peak=Math.max(peak,active);await new Promise(r=>setTimeout(r,5));active--;return n*2})
  assert.deepEqual(result,[0,2,4,6,8,10,12]);assert.equal(peak,3)
})
test('persistent library is cached, asynchronous, atomic and retains all data after ordered writes',async()=>{
  const dir=await fs.mkdtemp(path.join(__dirname,'test-storage-'))
  try{
    const file=path.join(dir,'data.json'),store=new DataStore(file)
    const data=await store.load();data.playlists=library(100).playlists
    await store.save(data)
    assert.equal(await store.load(),data)
    const writes=[]
    for(let i=0;i<5;i++){data.activeId=String(i);writes.push(store.save(data))}
    await Promise.all(writes);await store.flush()
    const loaded=await new DataStore(file).load()
    assert.equal(loaded.activeId,'4');assert.equal(loaded.playlists[0].songs.length,100)
    assert.deepEqual((await fs.readdir(dir)).sort(),['data.json'])
  }finally{await fs.rm(dir,{recursive:true,force:true})}
})
test('malformed persistent data is reported without replacing user data',async()=>{
  const dir=await fs.mkdtemp(path.join(__dirname,'test-storage-'))
  try{
    const file=path.join(dir,'data.json');await fs.writeFile(file,'{broken')
    await assert.rejects(new DataStore(file).load())
    assert.equal(await fs.readFile(file,'utf8'),'{broken')
  }finally{await fs.rm(dir,{recursive:true,force:true})}
})
