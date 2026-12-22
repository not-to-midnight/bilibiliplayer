const { contextBridge, ipcRenderer } = require('electron')
contextBridge.exposeInMainWorld('api', {
  getData: () => ipcRenderer.invoke('get-data'),
  saveData: (d) => ipcRenderer.invoke('save-data', d),
  loginCheck: () => ipcRenderer.invoke('login-check'),
  setCookie: (c) => ipcRenderer.invoke('set-cookie', c),
  listFolders: () => ipcRenderer.invoke('list-folders'),
  importFolder: (f) => ipcRenderer.invoke('import-folder', f),
  removePlaylist: (id) => ipcRenderer.invoke('remove-playlist', id),
  playUrl: (b, c) => ipcRenderer.invoke('play-url', { bvid: b, cid: c }),
  openExternal: (u) => ipcRenderer.invoke('open-external', u),
  qrGenerate: () => ipcRenderer.invoke('qr-generate'),
  qrPoll: (key) => ipcRenderer.invoke('qr-poll', key),
  addMv: (song) => ipcRenderer.invoke('add-mv', song),
  removeMv: (bvid) => ipcRenderer.invoke('remove-mv', bvid),
})
