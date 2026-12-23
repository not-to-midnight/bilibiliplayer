const fs = require('node:fs/promises')
const path = require('node:path')

const emptyData = () => ({ cookie: '', mid: '', playlists: [], activeId: '', mvList: [] })

class DataStore {
  constructor(file) {
    this.file = file
    this.data = null
    this.pending = null
    this.writes = Promise.resolve()
  }
  async load() {
    if (this.data) return this.data
    if (!this.pending) this.pending = fs.readFile(this.file, 'utf8').then(text => {
      const value = JSON.parse(text)
      if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('Invalid music data')
      return this.data = { ...emptyData(), ...value }
    }).catch(error => {
      if (error.code !== 'ENOENT') throw error // Never replace an unreadable library with an empty one.
      return this.data = emptyData()
    })
    return this.pending
  }
  async save(data) {
    const snapshot = JSON.stringify(data)
    this.data = data
    const write = this.writes.catch(() => {}).then(async () => {
      await fs.mkdir(path.dirname(this.file), { recursive: true })
      const temporary = this.file + '.tmp'
      await fs.writeFile(temporary, snapshot, 'utf8')
      await fs.rename(temporary, this.file)
    })
    this.writes = write
    return write
  }
  flush() { return this.writes }
}

class PlaybackResolver {
  constructor(request, { now = Date.now, capacity = 32, ttl = 60000 } = {}) {
    this.request = request
    this.now = now
    this.capacity = capacity
    this.ttl = ttl
    this.cache = new Map()
    this.pending = new Map()
    this.generation = 0
  }
  clear() { this.generation++; this.cache.clear(); this.pending.clear() }
  resolve(bvid, cid, cookie, mode = 'video') {
    const key = `${mode}:${bvid}:${cid}`
    const cached = this.cache.get(key)
    if (cached?.expires > this.now()) {
      this.cache.delete(key); this.cache.set(key, cached)
      return Promise.resolve(cached.value)
    }
    if (this.pending.has(key)) return this.pending.get(key)
    const generation = this.generation
    let task
    task = this.fetch(bvid, cid, cookie, mode).then(value => {
      // Signed URLs can expire before our short cache lifetime.
      const url = new URL(value.url)
      const deadline = url.searchParams.get('deadline')
      const serverExpiry = deadline && /^\d+$/.test(deadline) ? Number(deadline) * 1000 - 30000 : Infinity
      const expires = Math.min(this.now() + this.ttl, serverExpiry)
      if (generation === this.generation && expires > this.now()) {
        this.cache.set(key, { value, expires })
        while (this.cache.size > this.capacity) this.cache.delete(this.cache.keys().next().value)
      }
      return value
    }).finally(() => { if (this.pending.get(key) === task) this.pending.delete(key) })
    this.pending.set(key, task)
    return task
  }
  async fetch(bvid, cid, cookie, mode) {
    const base = `https://api.bilibili.com/x/player/playurl?bvid=${encodeURIComponent(bvid)}&cid=${encodeURIComponent(cid)}&qn=64&fourk=0`
    if (mode === 'audio') {
      try {
        const data = await this.request(base + '&fnval=16', cookie)
        // Prefer normal AAC audio. It plays directly without a video decoder or DASH video buffer.
        const stream = (data?.dash?.audio || []).filter(s => !s.codecs || s.codecs.startsWith('mp4a'))
          .sort((a, b) => (b.bandwidth || 0) - (a.bandwidth || 0))[0]
        const url = stream?.baseUrl || stream?.base_url
        if (url) return { url, backup: stream.backupUrl || stream.backup_url || [], audioOnly: true }
      } catch { /* Older/restricted videos retain the original progressive playback fallback. */ }
    }
    const data = await this.request(base + '&fnval=0', cookie)
    const stream = data?.durl?.[0]
    if (!stream?.url) throw new Error('未获取到播放地址，可能需要登录或视频不可播放')
    return { url: stream.url, backup: stream.backup_url || [], audioOnly: false }
  }
}

async function mapLimit(values, limit, worker) {
  const output = new Array(values.length)
  let next = 0
  await Promise.all(Array.from({ length: Math.min(limit, values.length) }, async () => {
    while (next < values.length) { const i = next++; output[i] = await worker(values[i], i) }
  }))
  return output
}

module.exports = { DataStore, PlaybackResolver, mapLimit }
