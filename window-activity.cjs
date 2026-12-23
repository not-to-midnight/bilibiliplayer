// No timer: native focus/visibility events decide whether UI work is useful.
function trackWindowActivity(win){
  let last
  function notify(){
    if(win.isDestroyed()||win.webContents.isDestroyed())return
    const active=win.isVisible()&&!win.isMinimized()&&win.isFocused()
    if(active===last)return
    last=active;win.webContents.send('window-active',active)
  }
  for(const name of ['focus','blur','show','hide','minimize','restore'])win.on(name,notify)
  win.webContents.on('did-finish-load',()=>{last=undefined;notify()})
  return notify
}
module.exports={trackWindowActivity}
