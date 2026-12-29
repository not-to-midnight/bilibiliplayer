// B 站音乐管理器 — Electron 主进程
// 职责：窗口、B站 API 代理（带登录 Cookie）、歌单持久化
const { app, BrowserWindow, ipcMain, dialog, shell, session, Menu } = require('electron')
const fs = require('fs')
const path = require('path')
const { DataStore, PlaybackResolver, mapLimit } = require('./performance.cjs')
const { trackWindowActivity } = require('./window-activity.cjs')

const DATA_FILE = path.join(app.getPath('userData'), 'bili-music-data.json')
const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36'
const HEADERS = { 'User-Agent': UA, 'Referer': 'https://www.bilibili.com/' }

const store = new DataStore(DATA_FILE)
const resolver = new PlaybackResolver(bili)
let win

function installMediaHeaders() {
  // B 站媒体直链要求 Referer/UA，否则渲染进程加载会被拒
  session.defaultSession.webRequest.onBeforeSendHeaders({ urls: ['*://*.bilivideo.com/*', '*://*.bilibili.com/*'] }, (details, cb) => {
    const h = { ...details.requestHeaders }
    h['Referer'] = 'https://www.bilibili.com/'
    h['User-Agent'] = UA
    cb({ requestHeaders: h })
  })
}

function createWindow() {
  installMediaHeaders()
  win = new BrowserWindow({
    width: 1180, height: 760, minWidth: 900, minHeight: 600,
    title: 'B 站音乐', backgroundColor: '#12141a',
    webPreferences: { nodeIntegration: false, contextIsolation: true, preload: path.join(__dirname, 'preload.js') },
  })
  win.loadFile(path.join(__dirname, 'index.html'))
  trackWindowActivity(win)
}
app.whenReady().then(() => { Menu.setApplicationMenu(null); createWindow() })
app.on('window-all-closed', () => app.quit())
let quitting = false
app.on('before-quit', event => {
  if (quitting) return
  event.preventDefault()
  quitting = true
  store.flush().catch(error => console.error('保存失败:', error.message)).finally(() => app.quit())
})

// ---- 数据持久化 ----
// 把摊平的多 P 条目归并为「一个合集歌曲 + parts 小节列表」（兼容旧数据）
function collapseParts(songs){
  const out=[], byBvid=new Map()
  for(const s of songs||[]){
    const key=s.bvid
    if(s.from==='multi' || (s.page && s.page>1)){
      const part={cid:s.cid,title:(s.title||'').replace(/^.*? - P\d+\s*/,''),duration:s.duration||0,page:s.page||1}
      if(!byBvid.has(key)){
        const baseTitle=(s.title||'').replace(/\s*-\s*P\d+\s*.*$/,'').trim()
        const entry={bvid:key,cid:s.cid,title:baseTitle,author:s.author||'',cover:s.cover||'',duration:0,
          favId:s.favId,parts:[part]}
        byBvid.set(key,entry);out.push(entry)
      }else{
        const e=byBvid.get(key)
        e.parts.push(part)
        e.duration+=part.duration
        e.cover=e.cover||s.cover||''
        e.author=e.author||s.author||''
      }
    }else{
      const entry={...s}
      if(!byBvid.has(key))byBvid.set(key,entry)
      out.push(entry)
    }
  }
  // 只有 1 个 part 的「合集」也视为普通单曲
  for(const e of byBvid.values()) if(e.parts && e.parts.length===1){ e.cid=e.parts[0].cid; e.duration=e.parts[0].duration; delete e.parts }
  return out
}
async function loadData(){
  const d=await store.load()
  if(d && Array.isArray(d.playlists)){
    let changed=false
    for(const p of d.playlists){
      if(Array.isArray(p.songs) && p.songs.some(s=>s.from==='multi'||(s.page&&s.page>1))){
        const collapsed=collapseParts(p.songs)
        if(collapsed.length!==p.songs.length){p.songs=collapsed;p.count=collapsed.length;changed=true}
      }
    }
    if(changed)await store.save(d)
  }
  return d
}
async function saveData(d) { return store.save(d) }

// ---- B 站 API ----
async function bili(url, cookie) {
  const headers = { ...HEADERS }
  if (cookie) headers.Cookie = cookie
  const r = await fetch(url, { headers, signal: AbortSignal.timeout(15000) })
  if (!r.ok) throw new Error(`HTTP ${r.status}`)
  const j = await r.json()
  if (j.code !== 0) throw new Error(`B站接口返回 ${j.code}: ${j.message}`)
  return j.data
}

// 获取收藏夹列表（需要 mid + cookie）
async function favFolders(mid, cookie) {
  const d = await bili(`https://api.bilibili.com/x/v3/fav/folder/created/list-all?up_mid=${mid}`, cookie)
  return (d?.list || []).map(f => ({ ...f, mediaCount: f.media_count ?? f.mediaCount ?? 0 }))
}

// 获取收藏夹里的视频（自动翻页直到取完）
async function favItems(pid, cookie) {
  const all = []
  for (let page = 1; page <= 50; page++) {
    const d = await bili(`https://api.bilibili.com/x/v3/fav/resource/list?media_id=${pid}&pn=${page}&ps=40&platform=web`, cookie)
    const medias = d?.medias || []
    for (const m of medias) all.push({
      bvid: m.bvid, cid: 0, title: m.title, author: m.owner?.name || '', duration: m.duration || 0,
      cover: m.cover || '', favId: String(pid),
    })
    if (!d?.has_more || medias.length === 0) break // B 站实际每页可能不足 ps（如 39 条）但仍有后续页，以 has_more 为准
  }
  return { items: all }
}

// 解析播放地址：fnval=0 返回带声音的 mp4（durl），音频/MV 共用
async function playUrl(bvid, cid, cookie, mode = 'video') {
  return resolver.resolve(bvid, cid, cookie, mode)
}

// ---- IPC ----
const playlistSummaries = playlists => playlists.map(({ songs, ...info }) => info)
ipcMain.handle('get-data', async () => {
  const d = await loadData()
  return { ...d, playlists: playlistSummaries(d.playlists) }
})
ipcMain.handle('get-playlist', async (_e, id) => {
  const d = await loadData()
  return d.playlists.find(p => p.id === id)?.songs || []
})
ipcMain.handle('save-data', async (_e, value) => {
  const d = await loadData()
  // The main process owns the library; stale renderer state cannot overwrite imports or login.
  if (typeof value.activeId === 'string') d.activeId = value.activeId
  await saveData(d)
})
ipcMain.handle('set-active', async (_e, id) => {
  const d = await loadData()
  if (d.activeId === id) return
  d.activeId = String(id || '')
  await saveData(d)
})

ipcMain.handle('login-check', async () => {
  const d = await loadData()
  if (!d.cookie) return { ok: false, msg: '未设置 Cookie' }
  try {
    // 用 nav 接口验证 cookie 和数据
    const info = await bili('https://api.bilibili.com/x/web-interface/nav', d.cookie)
    if (!info.isLogin) return { ok: false, msg: 'Cookie 无效或未登录' }
    if (d.mid !== String(info.mid)) {
      d.mid = String(info.mid)
      await saveData(d)
    }
    return { ok: true, mid: info.mid, name: info.uname }
  } catch (e) { return { ok: false, msg: e.message } }
})

ipcMain.handle('set-cookie', async (_e, cookie) => {
  const d = await loadData()
  d.cookie = cookie.trim()
  resolver.clear()
  await saveData(d)
  return d.cookie
})

ipcMain.handle('list-folders', async () => {
  const d = await loadData()
  return await favFolders(d.mid, d.cookie)
})

ipcMain.handle('import-folder', async (_e, folder) => {
  const d = await loadData()
  const { items } = await favItems(folder.id, d.cookie)
  // 逐条补 cid；多 P 视频按 pages 展开成多首歌（每首用分 P 的 cid/标题/时长）
  const groups = await mapLimit(items, 3, async it => {
    const enriched = []
    try {
      const v = await bili(`https://api.bilibili.com/x/web-interface/view?bvid=${it.bvid}`, d.cookie)
      const author = v.owner?.name || it.author
      const cover = v.pic || it.cover
      const pages = v.pages || []
      const title = v.title || it.title
      if (pages.length > 1) {
        // 一个多 P 视频 = 一首合集歌曲，parts 为小节列表；下一首不会进入小节
        enriched.push({
          bvid: it.bvid, cid: pages[0].cid, title, author, cover,
          duration: pages.reduce((sum, pg) => sum + (pg.duration || 0), 0),
          favId: String(folder.id),
          parts: pages.map(pg => ({
            cid: pg.cid, page: pg.page, title: pg.part || `P${pg.page}`, duration: pg.duration || 0,
          })),
        })
      } else {
        enriched.push({ ...it, cid: v.cid, title, author, cover, duration: v.duration || it.duration })
      }
    } catch { enriched.push(it) }
    return enriched
  })
  const enriched = groups.flat()
  const pl = { id: String(folder.id), name: folder.title, count: enriched.length, songs: enriched }
  const idx = d.playlists.findIndex(p => p.id === pl.id)
  if (idx >= 0) d.playlists[idx] = pl; else d.playlists.push(pl)
  await saveData(d)
  return pl
})

ipcMain.handle('remove-playlist', async (_e, id) => {
  const d = await loadData()
  d.playlists = d.playlists.filter(p => p.id !== id)
  await saveData(d)
  return playlistSummaries(d.playlists)
})

ipcMain.handle('play-url', async (_e, { bvid, cid, mode = 'video' }) => {
  const d = await loadData()
  if (!cid) {
    const info = await bili(`https://api.bilibili.com/x/web-interface/view?bvid=${encodeURIComponent(bvid)}`, d.cookie)
    cid = info.cid
  }
  return await playUrl(bvid, cid, d.cookie, mode)
})

// MV 列表：把 MV 也作为可管理项持久化
ipcMain.handle('add-mv', async (_e, song) => {
  const d = await loadData()
  d.mvList = d.mvList || []
  if (!d.mvList.some(m => m.bvid === song.bvid)) d.mvList.push(song)
  await saveData(d)
  return d.mvList
})
ipcMain.handle('remove-mv', async (_e, bvid) => {
  const d = await loadData(); d.mvList = (d.mvList || []).filter(m => m.bvid !== bvid)
  await saveData(d); return d.mvList
})

ipcMain.handle('open-external', (_e, url) => shell.openExternal(url))

// ---- 扫码登录 ----
const QR_HEADERS = { 'User-Agent': UA, 'Referer': 'https://passport.bilibili.com/login', 'Origin': 'https://passport.bilibili.com' }
const LOGIN_LOG = path.join(app.getPath('userData'), 'qr-login.log')
function qrlog(msg){ try { fs.appendFileSync(LOGIN_LOG, `[${new Date().toISOString()}] ${msg}\n`) } catch {} }
function collectSetCookies(r){
  const out = {}
  const list = typeof r.headers.getSetCookie === 'function' ? r.headers.getSetCookie() : []
  for (const line of list) {
    const pair = line.split(';')[0], i = pair.indexOf('=')
    if (i > 0) { const k = pair.slice(0,i).trim(), v = pair.slice(i+1).trim(); if (k && v) out[k] = v }
  }
  return out
}
let qrSessionCookies = {} // generate 时服务端下的 buvid 等，poll 必须带上
ipcMain.handle('qr-generate', async () => {
  const r = await fetch('https://passport.bilibili.com/x/passport-login/web/qrcode/generate', { headers: QR_HEADERS })
  qrSessionCookies = collectSetCookies(r)
  const j = await r.json()
  qrlog(`generate code=${j.code} cookies=${Object.keys(qrSessionCookies).join(',')}`)
  if (j.code !== 0) throw new Error(`生成二维码失败：${j.code} ${j.message}`)
  return j.data // { url, qrcode_key }
})
ipcMain.handle('qr-poll', async (_e, qrcode_key) => {
  const h = { ...QR_HEADERS }
  if (Object.keys(qrSessionCookies).length) h.Cookie = Object.entries(qrSessionCookies).map(([k,v])=>`${k}=${v}`).join('; ')
  const r = await fetch(`https://passport.bilibili.com/x/passport-login/web/qrcode/poll?qrcode_key=${qrcode_key}`, { headers: h })
  const newCookies = collectSetCookies(r)
  Object.assign(qrSessionCookies, newCookies)
  const j = await r.json()
  const d = j.data || {}
  qrlog(`poll outer=${j.code} code=${d.code} msg=${d.message} url=${(d.url||'').slice(0,120)} setcookies=${Object.keys(newCookies).join(',')}`)
  if (j.code !== 0) return { status: 'error', message: `接口异常 ${j.code}: ${j.message}` }
  if (d.code === 86101) return { status: 'waiting', message: '请使用 B 站 App 扫码' }
  if (d.code === 86090) return { status: 'scanned', message: '已扫码，请在手机上确认' }
  if (d.code === 86038) return { status: 'expired', message: '二维码已过期，请刷新' }
  if (d.code === 0) {
    const cookies = { ...newCookies, ...qrSessionCookies }
    // SESSDATA 可能在 query/hash，直接对整串正则提取
    const urlStr = d.url || ''
    for (const k of ['SESSDATA', 'bili_jct', 'DedeUserID', 'sid']) {
      const m = urlStr.match(new RegExp('[?&#]' + k + '=([^&#]+)'))
      if (m) cookies[k] = decodeURIComponent(m[1])
    }
    // 若 url 里没有 SESSDATA，请求一次该 url，从响应头拿 Set-Cookie
    if (!cookies.SESSDATA && urlStr.startsWith('http')) {
      try {
        const rr = await fetch(urlStr, { headers: QR_HEADERS, redirect: 'manual' })
        Object.assign(cookies, collectSetCookies(rr))
        qrlog(`fallback fetch url cookies=${Object.keys(collectSetCookies(rr)).join(',')}`)
      } catch (e) { qrlog(`fallback fetch err ${e.message}`) }
    }
    qrlog(`success cookies: ${Object.keys(cookies).join(',')} SESSDATA=${cookies.SESSDATA ? 'yes' : 'no'}`)
    if (!cookies.SESSDATA) return { status: 'error', message: `未获取到 SESSDATA（日志已存 ${path.basename(LOGIN_LOG)}），请手动输入 Cookie` }
    const cookie = Object.entries(cookies).map(([k, v]) => `${k}=${v}`).join('; ')
    resolver.clear()
    const d2 = await loadData(); d2.cookie = cookie
    if (cookies.DedeUserID) d2.mid = cookies.DedeUserID
    await saveData(d2) // 先落盘，避免 nav 校验波动丢掉已拿到的登录态
    let name = 'B 站用户'
    try {
      const info = await bili('https://api.bilibili.com/x/web-interface/nav', cookie)
      if (info.isLogin) { d2.mid = String(info.mid); name = info.uname }
    } catch {}
    await saveData(d2)
    return { status: 'ok', name, mid: d2.mid }
  }
  return { status: 'error', message: d.message || `未知状态 ${d.code}` }
})
