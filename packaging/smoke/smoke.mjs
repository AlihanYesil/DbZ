// Paketlenmiş uygulamayı gerçekten açıp dener ve ölçer: node smoke.mjs <uygulama klasörü> <ekran.png>
import fs from 'node:fs'
import http from 'node:http'
import net from 'node:net'
import os from 'node:os'
import path from 'node:path'
import { execSync, spawn, spawnSync } from 'node:child_process'
import { DatabaseSync } from 'node:sqlite'

const [source, screenshot] = process.argv.slice(2)
const mac = process.platform === 'darwin'
const work = fs.mkdtempSync(path.join(os.tmpdir(), 'dbz-smoke-'))
const app = path.join(work, 'app')
const out = path.join(work, 'jobs')
const db = path.join(work, 'olcum.db')
const problems = []
const check = (ok, text) => (console.log((ok ? 'tamam  ' : 'HATA   ') + text), ok || problems.push(text))
const run = (command) => { try { return execSync(command, { stdio: ['ignore', 'pipe', 'pipe'] }).toString() } catch (e) { return 'HATA ' + e.stderr } }

fs.cpSync(source, app, { recursive: true })
const file = new DatabaseSync(db)
file.exec(`CREATE TABLE olcum (id INTEGER PRIMARY KEY, ad TEXT, soyad TEXT, eposta TEXT, sehir TEXT, tutar REAL, adet INTEGER, tarih TEXT, aktif INTEGER, aciklama TEXT);
WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i+1 FROM n WHERE i<100000)
INSERT INTO olcum SELECT i,'Ayşe'||(i%997),'Çağrı'||(i%1013),'kisi'||i||'@ornek.test','Şehir '||(i%81),i*1.37,i%500,'2024-01-'||printf('%02d',i%28+1)||' 12:34:56',i%2,'Satır '||i||' için "tırnaklı" açıklama metni' FROM n;`)
file.close()

// düz parola isteyen sahte PostgreSQL: uygulamanın parolayı şifreleyip geri çözebildiğini gösterir
const passwords = []
const postgres = net.createServer((socket) => {
  socket.on('error', () => {})
  socket.on('data', (d) => {
    if (d[0] === 0x70) {
      passwords.push(d.subarray(5, -1).toString())
      const text = Buffer.from('SFATAL\0VFATAL\0C28P01\0Mdeneme\0\0')
      const size = Buffer.alloc(4)
      size.writeInt32BE(text.length + 4)
      socket.end(Buffer.concat([Buffer.from('E'), size, text]))
    } else if (d.length === 8) socket.write('N') // SSL ya da GSS isteği
    else socket.write(Buffer.from([0x52, 0, 0, 0, 8, 0, 0, 0, 3]))
  })
})
await new Promise((r) => postgres.listen(0, '127.0.0.1', r))

let finish
const reports = http.createServer((request, response) => {
  let body = ''
  request.on('data', (d) => (body += d)).on('end', () => { response.end(); finish(JSON.parse(body)) })
})
await new Promise((r) => reports.listen(0, '127.0.0.1', r))

function memory() {
  if (mac) return Math.round(run('ps -axo rss,comm').split('\n').filter((l) => /\/dbZ$|WebKit/.test(l)).reduce((a, l) => a + parseInt(l), 0) / 1024)
  let kb = 0
  for (const pid of fs.readdirSync('/proc').filter((x) => /^\d+$/.test(x))) {
    try {
      if (/dbZ|WebKit/.test(fs.readFileSync(`/proc/${pid}/comm`, 'utf8'))) kb += +/^Pss:\s+(\d+)/m.exec(fs.readFileSync(`/proc/${pid}/smaps_rollup`, 'utf8'))[1]
    } catch { /* süreç kapandı */ }
  }
  return Math.round(kb / 1024)
}

const html = path.join(app, 'wwwroot/index.html')
const page = fs.readFileSync(html, 'utf8')
async function open(step) {
  const name = `smoke${step}.js`
  const body = fs.readFileSync(new URL('page.js', import.meta.url), 'utf8')
  fs.writeFileSync(path.join(app, 'wwwroot/assets', name), `
const send = (o) => fetch('http://127.0.0.1:${reports.address().port}', { method: 'POST', mode: 'no-cors', body: JSON.stringify(o) })
const RUN = ${step}, DB = ${JSON.stringify(db)}, PG = ${postgres.address().port}, OUT = ${JSON.stringify(out)}
setTimeout(async () => { try { const r = await (async () => { ${body} })(); if (r !== 'reload') send(r) } catch (e) { send({ hata: String(e) }) } }, 1500)`)
  fs.writeFileSync(html, page.replace('</body>', `<script type="module" src="/assets/${name}"></script></body>`))
  const started = Date.now()
  const child = spawn(path.join(app, 'dbZ'), { stdio: ['ignore', 'ignore', 'pipe'] })
  let error = ''
  child.stderr.on('data', (d) => (error += d))
  const result = await new Promise((r) => {
    finish = r
    child.on('exit', (code) => r({ hata: `uygulama kapandı (${code}) ${error.slice(0, 1500)}` }))
    setTimeout(() => r({ hata: 'yanıt yok ' + error.slice(0, 1500) }), 60000)
  })
  if (result.loadedAt) result.acilis_ms = Math.round(result.loadedAt - started)
  delete result.loadedAt
  if (step === 1) {
    result.bellek_mb = memory()
    run(mac ? `screencapture -x "${screenshot}"` : `import -window root "${screenshot}"`)
  }
  child.removeAllListeners('exit')
  child.kill('SIGKILL')
  await new Promise((r) => setTimeout(r, 1000))
  return result
}

const first = await open(1)
console.log(JSON.stringify(first))
if (process.env.GITHUB_ACTIONS) console.log(`::notice title=olcum::${JSON.stringify(first)}`)
check(!first.hata, 'uygulama açıldı, 100.000 satır gösterildi ' + (first.hata ?? ''))
check(first.platform === (mac ? 'mac' : 'linux'), 'platform tanındı')
check(passwords.includes('şifre-Ğ1'), 'parola sunucuya doğru gitti')

passwords.length = 0
const second = await open(2)
check(!second.hata && passwords.includes('şifre-Ğ1'), 'yeniden açılınca kayıtlı parola okundu ' + (second.hata ?? ''))

const id = /^[0-9a-f]{32}$/.test(first.is) ? first.is : null
check(id, 'zamanlanmış iş kaydedildi ' + (id ? '' : first.is))
if (id) {
  const listed = run(mac ? 'launchctl list' : 'systemctl --user list-timers --all --no-pager')
  check(listed.includes(id), 'işletim sistemi işi listeliyor')
  if (mac) run(`launchctl start io.github.alihanyesil.dbz.${id}`)
  else run(`systemctl --user start dbz-${id}.service`)
  for (let i = 0; i < 20 && !(fs.existsSync(out) && fs.readdirSync(out).length); i++) await new Promise((r) => setTimeout(r, 500))
  const files = fs.existsSync(out) ? fs.readdirSync(out) : []
  check(files.length === 1 && fs.readFileSync(path.join(out, files[0]), 'utf8').trim().split('\n').length === 4, 'zamanlayıcı işi çalıştırıp CSV yazdı')
  if (mac) { run(`launchctl unload -w "$HOME/Library/LaunchAgents/io.github.alihanyesil.dbz.${id}.plist"; rm "$HOME/Library/LaunchAgents/io.github.alihanyesil.dbz.${id}.plist"`) }
  else run(`systemctl --user disable --now dbz-${id}.timer; rm "$HOME/.config/systemd/user/dbz-${id}".*`)
}
check(spawnSync(path.join(app, 'dbZ'), ['--job', 'yok']).status === 1, 'olmayan iş hata koduyla biter')

const text = problems.length ? 'SORUN: ' + problems.join(' | ') : 'hepsi geçti'
console.log(text)
if (process.env.GITHUB_ACTIONS) console.log(`::${problems.length ? 'error' : 'notice'} title=duman testi::${text.replace(/\n/g, ' ')}`)
process.exit(problems.length ? 1 : 0)
