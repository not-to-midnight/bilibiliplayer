const test=require('node:test')
const assert=require('node:assert/strict')
const path=require('node:path')
const {renderer}=require('./renderer-harness.cjs')

async function setup(options={}){
  const r=renderer(path.join(__dirname,'index.html'),{cookie:'',mid:'',activeId:'same',mvList:[{bvid:'legacy',cid:90,title:'Legacy MV'}],playlists:[{id:'same',name:'Shared queue',count:3,songs:[
    {bvid:'BVmulti',cid:1,title:'Part 1',author:'A',duration:180},
    {bvid:'BVmulti',cid:2,title:'Part 2',author:'A',duration:180},
    {bvid:'BVlast',cid:3,title:'Last track',author:'B',duration:180},
  ]}]},options)
  await r.ready()
  return r
}
test('switching music/MV keeps current part, queue and playing state',async()=>{
  const r=await setup()
  r.api.addMv=()=>{throw new Error('Must not create a separate MV collection')}
  await r.eval('play(1)')
  await r.eval("setPlaybackMode('video')")
  assert.equal(r.calls.at(-1).cid,2);assert.equal(r.calls.at(-1).mode,'video')
  assert.equal(r.eval('current'),1);assert.equal(r.eval('queue.length'),3)
  assert.equal(r.nodes.get('audio').paused,true)
  assert.equal(r.nodes.get('mvVideo').paused,false)
  assert.equal(r.nodes.get('playbackMode').getAttribute('aria-pressed'),'true')
  await r.eval("setPlaybackMode('audio')")
  assert.equal(r.calls.at(-1).cid,2);assert.equal(r.calls.at(-1).mode,'audio')
  assert.equal(r.nodes.get('mvWrap').classList.contains('show'),false)
})
test('MV previous and next use the current playlist, including distinct parts of one video',async()=>{
  const r=await setup()
  await r.eval('openMV(queue[0])')
  await r.nodes.get('mvNext2').onclick()
  assert.equal(r.calls.at(-1).cid,2)
  assert.equal(r.calls.at(-1).mode,'video')
  await r.nodes.get('mvPrev2').onclick()
  assert.equal(r.calls.at(-1).cid,1)
})
test('mode switching keeps volume and remembers the audible level across muting',async()=>{
  const r=await setup()
  await r.eval('play(0);applyVolume(37)')
  await r.eval("setPlaybackMode('video')")
  assert.equal(r.nodes.get('mvVideo').volume,.37)
  assert.equal(r.nodes.get('mvVolume').value,'37')
  assert.equal(r.nodes.get('mvVolumeValue').textContent,'37%')
  r.nodes.get('mvVolumeToggle').onclick()
  await r.eval("setPlaybackMode('audio')")
  assert.equal(r.nodes.get('audio').volume,0)
  r.nodes.get('volumeToggle').onclick()
  assert.equal(r.nodes.get('audio').volume,.37)
})
test('paused music remains paused while the requested playback position is restored in MV',async()=>{
  const r=await setup()
  await r.eval('play(1)')
  const audio=r.nodes.get('audio'),video=r.nodes.get('mvVideo')
  audio.currentTime=47;audio.pause()
  await r.eval("setPlaybackMode('video')")
  assert.equal(video.paused,true)
  video.duration=180;video.dispatchEvent({type:'loadedmetadata'})
  assert.equal(video.currentTime,47)
  assert.equal(r.eval('playing'),false)
})
test('changing mode before selecting a track applies to the next click without creating another list',async()=>{
  const r=await setup()
  await r.eval("setPlaybackMode('video')")
  assert.equal(r.calls.length,0)
  await r.eval('play(2)')
  assert.equal(r.calls.at(-1).mode,'video');assert.equal(r.calls.at(-1).cid,3)
  assert.equal(r.eval('queue.length'),3)
})
test('rapid mode changes ignore stale media responses',async()=>{
  const r=await setup(),requests=[]
  await r.eval('play(0)')
  r.api.playUrl=(_b,_c,mode)=>new Promise(resolve=>requests.push({mode,resolve}))
  const video=r.eval("setPlaybackMode('video')")
  const audio=r.eval("setPlaybackMode('audio')")
  requests[1].resolve({url:'https://test.invalid/audio-current'});await audio
  requests[0].resolve({url:'https://test.invalid/video-stale'});await video
  assert.equal(r.nodes.get('audio').src,'https://test.invalid/audio-current')
  assert.equal(r.nodes.get('mvVideo').src,'')
  assert.equal(r.nodes.get('mvWrap').classList.contains('show'),false)
})
test('one playback order menu is exclusive and stays selected between music and MV',async()=>{
  const r=await setup()
  await r.eval('play(1)')
  for(const [order,shuffled,repeat] of [['shuffle',true,0],['repeat',false,1],['single',false,2],['sequential',false,0]]){
    r.nodes.get('order-'+order).onclick()
    await r.nodes.get('playbackMode').onclick()
    assert.equal(r.eval('shuffle'),shuffled)
    assert.equal(r.eval('loopMode'),repeat)
    assert.equal(r.eval('playbackOrder'),order)
    assert.equal(r.nodes.get('order-'+order).getAttribute('aria-checked'),'true')
    for(const other of ['shuffle','repeat','single','sequential'].filter(key=>key!==order))
      assert.equal(r.nodes.get('order-'+other).getAttribute('aria-checked'),'false')
  }
})
test('menu choices govern end-of-track behavior for both music and MV',async()=>{
  const r=await setup()
  for(const mode of ['audio','video']){
    await r.eval(`setPlaybackMode('${mode}')`)
    for(const order of ['repeat','single','sequential']){
      r.nodes.get('order-'+order).onclick()
      await r.eval('play(2)')
      const before=r.calls.length
      await r.eval('next(true)')
      assert.equal(r.eval('current'),order==='repeat'?0:2)
      assert.equal(r.calls.length,before+(order==='repeat'?1:0))
      if(order==='sequential')assert.equal(r.eval('playing'),false)
    }
  }
})

test('music/MV mode and playback order survive a fresh renderer without autoplay',async()=>{
  const storage=new Map(),key='bili-music.playback-preferences.v1'
  for(const [mode,order] of [['video','single'],['audio','shuffle'],['video','repeat'],['audio','sequential']]){
    const previous=await setup({storage})
    await previous.eval(`setPlaybackMode('${mode}')`)
    previous.nodes.get('order-'+order).onclick()
    assert.deepEqual(JSON.parse(storage.get(key)),{mode,order})
    const next=await setup({storage})
    assert.equal(next.eval('playbackMode'),mode)
    assert.equal(next.eval('playbackOrder'),order)
    assert.equal(next.nodes.get('playbackMode').getAttribute('aria-pressed'),String(mode==='video'))
    assert.equal(next.nodes.get('order-'+order).getAttribute('aria-checked'),'true')
    assert.equal(next.nodes.get('playbackOrderMenu').hidden,true)
    assert.equal(next.calls.length,0)
    assert.equal(next.eval('document.activeElement?.id'),undefined)
    await next.eval('play(1)')
    assert.equal(next.calls.at(-1).mode,mode)
    assert.equal(next.calls.at(-1).cid,2)
  }
})
test('MV badge and return button also persist the selected mode',async()=>{
  const storage=new Map(),r=await setup({storage})
  await r.eval('openMV(queue[2])')
  const mv=await setup({storage});assert.equal(mv.eval('playbackMode'),'video')
  await r.nodes.get('mvClose').onclick()
  const music=await setup({storage});assert.equal(music.eval('playbackMode'),'audio')
})
test('invalid saved preferences fall back independently without blocking startup',async()=>{
  const key='bili-music.playback-preferences.v1'
  for(const value of ['{','null','false','[]','{"mode":"bad","order":"constructor"}']){
    const r=await setup({storage:new Map([[key,value]])})
    assert.equal(r.eval('playbackMode'),'audio');assert.equal(r.eval('playbackOrder'),'sequential')
    assert.equal(r.eval('queue.length'),3)
  }
  const r=await setup({storage:new Map([[key,'{"mode":"video","order":"bad"}']])})
  assert.equal(r.eval('playbackMode'),'video');assert.equal(r.eval('playbackOrder'),'sequential')
})
test('unavailable preference storage preserves playback and switching',async()=>{
  const r=await setup({localStorage:{getItem(){throw Error('Storage unavailable')},setItem(){throw Error('Storage unavailable')}}})
  await r.eval("setPlaybackMode('video')")
  r.nodes.get('order-single').onclick()
  await r.eval('play(0)')
  assert.equal(r.eval('playbackMode'),'video');assert.equal(r.eval('loopMode'),2)
  assert.equal(r.calls.at(-1).mode,'video')
})
