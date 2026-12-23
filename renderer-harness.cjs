// Offline DOM/IPC fixture for renderer behavior. It is not a browser performance profiler.
const vm = require('node:vm')
const fs = require('node:fs')

function renderer(file, library, options={}) {
  let createdRows=0, reads=0, saved=0,playlistReads=0
  const html=fs.readFileSync(file,'utf8')
  const lazyPlaylists=html.includes('api.getPlaylist')
  const nodes=new Map(), frames=new Map(), calls=[]
  let nextFrame=1
  class Element {
    constructor(id='') {
      this.attributes={};this.id=id;this.children=[];this.dataset={};this.handlers={};this.value='';this.textContent='';this._html=''
      this.style={setProperty(){}};this.scrollTop=0;this.clientHeight=400;this.offsetTop=id==='songList'?32:0
      this.paused=true;this.volume=.7;this.duration=NaN;this.currentTime=0;this.src='';this.isFragment=false
      const classes=new Set()
      this.classList={add:(...args)=>args.forEach(x=>classes.add(x)),remove:(...args)=>args.forEach(x=>classes.delete(x)),contains:x=>classes.has(x),toggle:(x,on)=>{if(on===undefined)on=!classes.has(x);on?classes.add(x):classes.delete(x);return on}}
    }
    set className(value){this._className=value;if(value.split(' ').includes('song'))createdRows++}
    get className(){return this._className||''}
    set innerHTML(value){this._html=value;this.children=[]}
    get innerHTML(){return this._html}
    appendChild(child){if(child.isFragment)this.children.push(...child.children);else this.children.push(child);return child}
    replaceChildren(...children){this.children=[];children.forEach(child=>this.appendChild(child))}
    querySelector(selector){this.queries??=new Map();if(!this.queries.has(selector))this.queries.set(selector,new Element());return this.queries.get(selector)}
    addEventListener(name,fn){(this.handlers[name]??=[]).push(fn)}
    removeEventListener(name,fn){this.handlers[name]=(this.handlers[name]||[]).filter(handler=>handler!==fn)}
    dispatchEvent(event){for(const fn of this.handlers[event.type]||[])fn(event);return true}
    getBoundingClientRect(){return {left:0,top:0,width:400,height:this.clientHeight}}
    pause(){const change=!this.paused;this.paused=true;if(change){this.onpause?.();this.dispatchEvent({type:'pause'})}}
    async play(){this.paused=false;this.onplay?.();this.dispatchEvent({type:'play'})}
    setAttribute(name,value){this.attributes[name]=String(value)}
    getAttribute(name){return this.attributes[name]??null}
    focus(){document.activeElement=this}
    removeAttribute(name){delete this.attributes[name];this[name]=''}
    load(){this.loaded=true}
  }
  const get=id=>{if(!nodes.has(id))nodes.set(id,new Element(id));return nodes.get(id)}
  const document={hidden:false,body:get('body'),getElementById:get,createElement:()=>new Element(),
    createDocumentFragment:()=>{const el=new Element();el.isFragment=true;return el},
    querySelector:selector=>get(selector==='.list-wrap'?'listScroller':selector),addEventListener(){}}
  let windowActiveCallback
  const api={getData:async()=>{reads++;const data=structuredClone(library);if(lazyPlaylists)data.playlists=data.playlists.map(({songs,...info})=>info);return data},saveData:async()=>{saved++},setActive:async()=>{saved++},
    getPlaylist:async id=>{playlistReads++;return structuredClone(library.playlists.find(p=>p.id===id)?.songs||[])},
    loginCheck:async()=>({ok:false}),playUrl:(bvid,cid,mode)=>{calls.push({bvid,cid,mode});return Promise.resolve({url:'https://test.invalid/'+cid})},
    addMv:async song=>[song],removeMv:async()=>[],onWindowActive:callback=>{windowActiveCallback=callback}}
  const timers=new Map();let nextTimer=1
  const storage=options.storage||new Map()
  const localStorage=options.localStorage||{getItem:key=>storage.get(key)??null,setItem:(key,value)=>storage.set(key,String(value))}
  const context=vm.createContext({document,api,console,URL,Math,Number,String,Map,WeakMap,Promise,performance,localStorage,
    setTimeout:fn=>{const key=nextTimer++;timers.set(key,fn);return key},clearTimeout:key=>timers.delete(key),setInterval:()=>1,clearInterval(){},
    requestAnimationFrame:fn=>{const key=nextFrame++;frames.set(key,fn);return key},
    cancelAnimationFrame:key=>frames.delete(key),ResizeObserver:class{observe(){}},confirm:()=>true,
    Event:class{constructor(type){this.type=type}}})
  context.window=context;context.addEventListener=()=>{}
  vm.runInContext(html.match(/<script>([\s\S]*)<\/script>/)[1],context,{filename:file})
  return {context,nodes,calls,api,frames,timers,setWindowActive:active=>windowActiveCallback?.(active),eval:source=>vm.runInContext(source,context),
    stats:()=>({createdRows,reads,saved,playlistReads,visibleRows:get('songList').children.length,pendingFrames:frames.size}),
    async ready(){await new Promise(resolve=>setImmediate(resolve))},
    flushFrames(){const pending=[...frames.values()];frames.clear();for(const fn of pending)fn(0)},
    flushTimers(){const pending=[...timers.values()];timers.clear();for(const fn of pending)fn()}}
}
module.exports={renderer}
