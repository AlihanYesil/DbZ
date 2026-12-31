// Uygulamanın içinde çalışır (smoke.mjs ekler). DB: ölçüm dosyası, PG: sahte PostgreSQL kapısı, OUT: iş klasörü.
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const frame = () => new Promise((r) => requestAnimationFrame(r))
const headers = { 'X-dbZ-Key': sessionStorage.getItem('dbz_key') }
const call = async (method, params = {}) => {
  const id = 's' + Math.random()
  let r = await fetch('/rpc', { method: 'POST', headers, body: JSON.stringify({ id, method, params }) })
  while (r.status === 202 || r.status === 404) {
    r = await fetch('/late/' + id, { headers })
    if (r.status === 404) await sleep(4)
  }
  return r.json()
}
const must = async (method, params) => {
  const r = await call(method, params)
  if (!r.ok) throw new Error(method + ': ' + r.error)
  return r.data
}
const query = (connectionId, sql) => call('query.execute', { connectionId, database: 'main', sql, maxRows: 0, noHistory: true, requestId: 's' + Math.random() })
const profile = { id: '', host: '127.0.0.1', port: 0, database: 'main', username: '', group: '', color: '#38bdf8' }
const list = await must('connections.list')

if (RUN === 2) {
  // yeniden açılış: kayıtlı parola çözülüp sunucuya gitmeli
  await query(list.find((c) => c.name === 'smoke-pg').id, 'select 1')
  return { yeniden: 'tamam' }
}

if (!list.some((c) => c.name === 'smoke')) {
  const nav = performance.getEntriesByType('navigation')[0]
  const c = await must('connections.save', { ...profile, name: 'smoke', engine: 'sqlite', host: DB })
  const pg = await must('connections.save', { ...profile, name: 'smoke-pg', engine: 'postgres', port: PG, username: 'u', password: 'şifre-Ğ1' })
  await query(pg.id, 'select 1')
  sessionStorage.setItem('loaded', performance.timeOrigin + nav.domContentLoadedEventEnd)
  const sql = 'SELECT * FROM olcum'
  // eski sürümün kaydındaki kaydedilmemiş sorgu ilk açılışta bir kez geri gelir (workspace.ts)
  const tabs = JSON.stringify({ tabs: [{ id: 'q1', kind: 'query', title: 'smoke-sorgu', connectionId: c.id, database: 'main', sql, openedSql: '' }] })
  window.addEventListener('pagehide', () => localStorage.setItem('dbz_tabs', tabs))
  location.reload()
  return 'reload'
}

const out = { loadedAt: +sessionStorage.getItem('loaded'), pencere: innerWidth + 'x' + innerHeight + '@' + devicePixelRatio, platform: document.documentElement.dataset.platform }
const conn = list.find((c) => c.name === 'smoke').id
const median = (a) => Math.round(a.sort((x, y) => x - y)[a.length >> 1])
for (const [name, n, times] of [['10k', 10000, 5], ['100k', 100000, 3]]) {
  const t = []
  for (let i = 0; i < times; i++) {
    const s = performance.now()
    const r = await query(conn, `SELECT * FROM olcum LIMIT ${n}`)
    t.push(performance.now() - s)
    if (r.data?.rows?.length !== n) throw new Error('satır sayısı: ' + (r.data?.rows?.length ?? r.error))
  }
  out['sorgu_' + name + '_ms'] = median(t)
}

const visible = (sel) => [...document.querySelectorAll(sel)].filter((e) => e.offsetParent)
const grid = () => visible('.flex-1.overflow-auto.outline-none')[0]
const tab = visible('span').find((e) => e.textContent === 'smoke-sorgu')
if (!tab) throw new Error('kaydedilmemiş sorgu geri gelmedi')
tab.click()
await sleep(1000)
const limit = visible('select').find((s) => [...s.options].some((o) => o.value === '5000'))
Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, 'value').set.call(limit, '0')
limit.dispatchEvent(new Event('change', { bubbles: true }))
await sleep(500)
let s = performance.now()
visible('button').find((b) => b.textContent.includes('F5')).click()
while (!(grid()?.scrollHeight > 31 * 95000)) {
  if (performance.now() - s > 20000) throw new Error('sonuç tablosu gelmedi')
  await frame()
}
await frame()
out.ekranda_100k_ms = Math.round(performance.now() - s)
await sleep(1500)
const f = []
let last = performance.now()
s = last
while (last - s < 4000) {
  grid().scrollTop += 90
  await frame()
  const now = performance.now()
  f.push(now - last)
  last = now
}
f.sort((a, b) => a - b)
out.kaydirma_fps = Math.round(f.length / 4)
out.kare_p95_ms = Math.round(f[Math.floor(f.length * 0.95)])

const job = await call('jobs.save', { id: '', name: 'smoke', kind: 'query', connectionId: conn, database: 'main', sql: 'SELECT id, ad FROM olcum LIMIT 3', folder: OUT, schedule: 'daily', time: '03:00' })
out.is = job.ok ? job.data.id : job.error
return out
