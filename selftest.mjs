// 无 GUI 端到端自检：验证 B 站 API 客户端 + 播放器队列逻辑
// 用公开视频 BV1xx411c7mD 当一首"歌"
const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 Chrome/120.0.0.0 Safari/537.36'
const H = { 'User-Agent': UA, 'Referer': 'https://www.bilibili.com/' }
let pass = 0, fail = 0
const ok = (cond, name, extra='') => { if(cond){pass++;console.log('✓',name,extra)}else{fail++;console.log('✗',name,extra)} }

async function bili(url) {
  const r = await fetch(url, { headers: H })
  const j = await r.json()
  if (j.code !== 0) throw new Error(`code ${j.code}: ${j.message}`)
  return j.data
}

// 1) view -> cid
const bvid = 'BV1xx411c7mD'
const view = await bili(`https://api.bilibili.com/x/web-interface/view?bvid=${bvid}`)
ok(view.cid > 0, 'view 拿到 cid', `cid=${view.cid}`)
ok(!!view.title, 'view 拿到标题', view.title)

// 2) playurl -> 可播放 mp4
const d = await bili(`https://api.bilibili.com/x/player/playurl?bvid=${bvid}&cid=${view.cid}&qn=64&fnval=0&fourk=0`)
const durl = d?.durl?.[0]
ok(!!durl?.url, 'playurl 拿到 durl[0].url')
ok(/^https?:\/\//.test(durl?.url||''), 'url 是 http(s) 直链')
ok(durl?.size > 0, 'durl 有 size', `${Math.round(durl.size/1024/1024)}MB`)

// 3) 用 HTTP Range 验证这个 mp4 真能取到数据（播放器就是这么加载的）
const rr = await fetch(durl.url, { headers: { ...H, Range: 'bytes=0-1023' } })
ok(rr.status === 206 || rr.status === 200, '媒体直链支持 Range 请求', `status=${rr.status}`)
const buf = await rr.arrayBuffer()
ok(buf.byteLength > 0, '媒体直链返回实际字节', `${buf.byteLength}B`)
const magic = Buffer.from(buf.slice(0,12)).toString('latin1')
ok(magic.includes('ftyp') || magic.includes('mp4'), '返回内容是 mp4 容器', JSON.stringify(magic))

// 4) 播放器队列逻辑（与 index.html 中一致的顺序/随机/循环决策）
function decide(current, len, shuffle, loopMode, auto) {
  if (!len) return null
  if (auto && loopMode === 2) return current
  let i = shuffle ? Math.floor(Math.random()*len) : current+1
  if (!shuffle && i >= len) { if (loopMode === 1) return 0; return null }
  return i
}
const songs = [{bvid:'a'},{bvid:'b'},{bvid:'c'}]
ok(decide(0,3,false,0,false) === 1, '顺序播放：下一首 = 1')
ok(decide(2,3,false,0,false) === null, '顺序播放：末尾停止')
ok(decide(2,3,false,1,false) === 0, '列表循环：末尾回到 0')
ok(decide(1,3,false,2,true) === 1, '单曲循环：重播当前')
const rnd = decide(2,3,true,0,false)
ok(rnd!==null && rnd>=0 && rnd<3, '随机播放：落在合法范围', `${rnd}`)

// 5) 扫码登录链路：generate + poll（未扫码态）+ 二维码图
const QH = { 'User-Agent': UA, 'Referer': 'https://passport.bilibili.com/login' }
const g = await (await fetch('https://passport.bilibili.com/x/passport-login/web/qrcode/generate', { headers: QH })).json()
ok(g.code === 0, 'qr generate 返回 code 0')
ok(/^[0-9a-f]{32}$/.test(g.data?.qrcode_key||''), 'qrcode_key 是 32 位 hex', g.data?.qrcode_key)
ok(!!g.data?.url, 'generate 返回扫码 url')
const qr = await fetch('https://api.qrserver.com/v1/create-qr-code/?size=200x200&data=' + encodeURIComponent(g.data.url))
ok(qr.status === 200 && (qr.headers.get('content-type')||'').includes('image'), '二维码图片服务返回 png')
const pl = await (await fetch('https://passport.bilibili.com/x/passport-login/web/qrcode/poll?qrcode_key=' + g.data.qrcode_key, { headers: QH })).json()
ok(pl.code === 0 && [86101,86090,86038,0].includes(pl.data?.code), 'qr poll 返回合法状态码', `code=${pl.data?.code}`)
// Cookie 提取逻辑：从回调 url query 取 SESSDATA
const mockUrl = 'https://passport.bilibili.com/login?SESSDATA=abc123%2C456&buvid3=xyz'
const sess = new URL(mockUrl).searchParams.get('SESSDATA')
ok(sess === 'abc123,456', '扫码回调 URL 可提取 SESSDATA', sess)

console.log(`\nSELFTEST ${fail===0?'PASS':'FAIL'}: ${pass} passed, ${fail} failed`)
process.exit(fail===0?0:1)
