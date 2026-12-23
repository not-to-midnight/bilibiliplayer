const { contextBridge, ipcRenderer } = require('electron')
contextBridge.exposeInMainWorld('api', {
  getData: () => ipcRenderer.invoke('get-data'),
  getPlaylist: (id) => ipcRenderer.invoke('get-playlist', id),
  setActive: (id) => ipcRenderer.invoke('set-active', id),
  onWindowActive: (callback) => {
    const listener = (_event, active) => callback(active)
    ipcRenderer.on('window-active', listener)
    return () => ipcRenderer.removeListener('window-active', listener)
  },
  saveData: (d) => ipcRenderer.invoke('save-data', d),
  loginCheck: () => ipcRenderer.invoke('login-check'),
  setCookie: (c) => ipcRenderer.invoke('set-cookie', c),
  listFolders: () => ipcRenderer.invoke('list-folders'),
  importFolder: (f) => ipcRenderer.invoke('import-folder', f),
  removePlaylist: (id) => ipcRenderer.invoke('remove-playlist', id),
  playUrl: (b, c, mode = 'video') => ipcRenderer.invoke('play-url', { bvid: b, cid: c, mode }),
  openExternal: (u) => ipcRenderer.invoke('open-external', u),
  qrGenerate: () => ipcRenderer.invoke('qr-generate'),
  qrPoll: (key) => ipcRenderer.invoke('qr-poll', key),
  addMv: (song) => ipcRenderer.invoke('add-mv', song),
  removeMv: (bvid) => ipcRenderer.invoke('remove-mv', bvid),
})
