import { CellValue, ConnectionProfile, DbEngine, ResultColumn } from '../types/db'
import { L, locale } from '../i18n'

/** Süre saniye olarak: "0,009 sn", "157,1 sn". */
export function formatSeconds(ms: number): string {
  const digits = ms < 10_000 ? { maximumFractionDigits: 3 } : { minimumFractionDigits: 1, maximumFractionDigits: 1 }
  return L('{0} sn', (ms / 1000).toLocaleString(locale, digits))
}

export function formatBytes(bytes?: number | null): string {
  if (bytes == null || isNaN(bytes)) return '—'
  if (bytes < 1024) return `${bytes} B`
  const units = ['KB', 'MB', 'GB', 'TB']
  let val = bytes / 1024
  let i = 0
  while (val >= 1024 && i < units.length - 1) {
    val /= 1024
    i++
  }
  return `${val < 10 ? val.toFixed(1) : Math.round(val)} ${units[i]}`
}

export function formatNumber(num?: number | null): string {
  if (num == null || isNaN(num)) return '—'
  if (num >= 1_000_000) return `${(num / 1_000_000).toFixed(1)}M`
  if (num >= 10_000) return `${(num / 1_000).toFixed(1)}K`
  return num.toLocaleString(locale)
}

export const ENGINES: Record<DbEngine, { label: string; short: string; port: number; database: string; user: string; color: string; css: string }> = {
  postgres: { label: 'PostgreSQL', short: 'PG', port: 5432, database: 'postgres', user: 'postgres', color: '#818cf8', css: 'pg' },
  mssql: { label: 'SQL Server', short: 'MS', port: 1433, database: 'master', user: 'sa', color: '#fbbf24', css: 'mssql' },
  mysql: { label: 'MySQL / MariaDB', short: 'MY', port: 3306, database: '', user: 'root', color: '#2dd4bf', css: 'mysql' },
  redis: { label: 'Redis', short: 'RD', port: 6379, database: '0', user: '', color: '#fb7185', css: 'redis' },
  sqlite: { label: 'SQLite', short: 'SL', port: 0, database: 'main', user: '', color: '#94a3b8', css: 'sqlite' },
  oracle: { label: 'Oracle', short: 'OR', port: 1521, database: 'FREEPDB1', user: 'system', color: '#f97316', css: 'oracle' },
  mongodb: { label: 'MongoDB', short: 'MG', port: 27017, database: 'test', user: '', color: '#4ade80', css: 'mongo' },
}

/** Yönetim araçları (yedek, transfer, eşitleme, tablo tasarımı…) yalnızca bu motorlarda var. */
export const fullTools = (engine: DbEngine) => engine !== 'redis' && engine !== 'oracle' && engine !== 'mongodb'

/** Metin literali. MySQL'de ters eğik çizgi kaçış karakteridir. */
export function sqlString(text: string, engine: DbEngine, unicode = false): string {
  const body = (engine === 'mysql' ? text.replace(/\\/g, '\\\\') : text).replace(/'/g, "''")
  const n = engine === 'mssql' && (unicode || /[^\x00-\x7F]/.test(text))
  return `${n ? 'N' : ''}'${body}'`
}

export function quoteIdent(ident: string, engine: DbEngine): string {
  if (engine === 'mysql') return `\`${ident.replace(/`/g, '``')}\``
  if (engine === 'mssql') return `[${ident.replace(/]/g, ']]')}]`
  return `"${ident.replace(/"/g, '""')}"`
}

/** Ağaçtaki fonksiyon / prosedür için hazır çağrı. PostgreSQL adı imzasıyla gelir: "topla(n integer)". */
export function routineCall(engine: DbEngine, schema: string, name: string, kind: 'function' | 'procedure'): string {
  let bare = name
  let args = ''
  const signature = engine === 'postgres' ? name.match(/^([^(]*)\((.*)\)$/s) : null
  if (signature) {
    bare = signature[1]
    // parametreler yorum olarak durur; değerleri kullanıcı yazar
    args = signature[2] ? `/* ${signature[2].replace(/\*\//g, '')} */` : ''
  }
  const full = engine === 'mysql' ? quoteIdent(bare, engine) : `${quoteIdent(schema, engine)}.${quoteIdent(bare, engine)}`
  if (kind === 'function') return `SELECT ${full}(${args})${engine === 'oracle' ? ' FROM dual' : ''};`
  if (engine === 'oracle') return `BEGIN\n  ${full}();\nEND;`
  if (engine === 'mssql') return `EXEC ${full};`
  return `CALL ${full}(${args});`
}

export function buildSelectSql(
  engine: DbEngine,
  schema: string,
  table: string,
  limit = 100
): string {
  const full = `${quoteIdent(schema, engine)}.${quoteIdent(table, engine)}`
  if (engine === 'mssql') return `SELECT TOP (${limit}) *\nFROM ${full};`
  if (engine === 'oracle') return `SELECT *\nFROM ${full}\nFETCH FIRST ${limit} ROWS ONLY;`
  if (engine === 'mongodb') return `db.getCollection(${JSON.stringify(table)}).find({}).limit(${limit});`
  return `SELECT *\nFROM ${full}\nLIMIT ${limit};`
}

export function toCsv(columns: ResultColumn[], rows: CellValue[][]): string {
  const esc = (v: CellValue): string => {
    if (v === null || v === undefined) return ''
    const s = String(v)
    if (/[",\r\n]/.test(s)) return `"${s.replace(/"/g, '""')}"`
    return s
  }
  const header = columns.map((c) => esc(c.name)).join(',')
  const body = rows.map((r) => r.map(esc).join(',')).join('\r\n')
  return `${header}\r\n${body}`
}

export function toJson(columns: ResultColumn[], rows: CellValue[][]): string {
  const arr = rows.map((r) => {
    const obj: Record<string, CellValue> = {}
    columns.forEach((c, i) => {
      obj[c.name] = r[i] ?? null
    })
    return obj
  })
  return JSON.stringify(arr, null, 2)
}

export function toInsertSql(
  engine: DbEngine,
  schema: string,
  table: string,
  columns: ResultColumn[],
  rows: CellValue[][]
): string {
  const full = `${quoteIdent(schema, engine)}.${quoteIdent(table, engine)}`
  const colList = columns.map((c) => quoteIdent(c.name, engine)).join(', ')
  const fmtVal = (v: CellValue): string => {
    if (v === null || v === undefined) return 'NULL'
    if (typeof v === 'boolean') return engine === 'mssql' ? (v ? '1' : '0') : v ? 'TRUE' : 'FALSE'
    if (typeof v === 'number') return String(v)
    return sqlString(String(v), engine)
  }
  return rows
    .map((r) => `INSERT INTO ${full} (${colList}) VALUES (${r.map(fmtVal).join(', ')});`)
    .join('\n')
}

/** Adresteki kullanıcı ve parolayı ayırır: parola ad ya da adres olarak düz metin saklanmasın. */
export function splitMongoUri(uri: string): { host: string; username: string; password: string } {
  const m = uri.match(/^(mongodb(?:\+srv)?:\/\/)([^/?]*)@(.*)$/i)
  if (!m) return { host: uri, username: '', password: '' }
  const [user, ...rest] = m[2].split(':')
  return { host: m[1] + m[3], username: decodeURIComponent(user), password: decodeURIComponent(rest.join(':')) }
}

export function parseConnectionString(raw: string): Partial<ConnectionProfile> | null {
  const s = raw.trim()
  if (!s) return null

  // MongoDB: adres olduğu gibi Host alanına yazılır (srv ve çoklu sunucu da çalışsın)
  if (/^mongodb(\+srv)?:\/\//i.test(s)) {
    const database = s.match(/^[^/]+\/\/[^/]+\/([^?]+)/)?.[1]
    const { host, username, password } = splitMongoUri(s)
    return { engine: 'mongodb', host, database: database ? decodeURIComponent(database) : 'test', username, password }
  }

  // PostgreSQL URI: postgres://user:pass@host:port/db?sslmode=require
  if (/^postgres(ql)?:\/\//i.test(s)) {
    try {
      const url = new URL(s)
      const ssl = url.searchParams.get('sslmode')?.toLowerCase()
      const sslMode: ConnectionProfile['sslMode'] =
        ssl === 'disable'
          ? 'Disable'
          : ssl === 'require'
          ? 'Require'
          : ssl === 'verify-full'
          ? 'VerifyFull'
          : 'Prefer'
      return {
        engine: 'postgres',
        host: url.hostname || 'localhost',
        port: url.port ? Number(url.port) : 5432,
        database: url.pathname.replace(/^\//, '') || 'postgres',
        username: decodeURIComponent(url.username || 'postgres'),
        password: decodeURIComponent(url.password || ''),
        sslMode,
      }
    } catch {
      return null
    }
  }

  // Redis URI: redis://user:pass@host:port/0 (rediss:// = TLS)
  if (/^rediss?:\/\//i.test(s)) {
    try {
      const url = new URL(s)
      return {
        engine: 'redis',
        host: url.hostname || 'localhost',
        port: url.port ? Number(url.port) : 6379,
        database: url.pathname.replace(/^\//, '') || '0',
        username: decodeURIComponent(url.username),
        password: decodeURIComponent(url.password),
        encrypt: /^rediss:/i.test(s),
      }
    } catch {
      return null
    }
  }

  // MySQL / MariaDB URI: mysql://user:pass@host:port/db
  if (/^(mysql|mariadb):\/\//i.test(s)) {
    try {
      const url = new URL(s)
      return {
        engine: 'mysql',
        host: url.hostname || 'localhost',
        port: url.port ? Number(url.port) : 3306,
        database: url.pathname.replace(/^\//, ''),
        username: decodeURIComponent(url.username || 'root'),
        password: decodeURIComponent(url.password || ''),
      }
    } catch {
      return null
    }
  }

  // MSSQL or Npgsql key=value; style
  if (s.includes('=')) {
    const kv = new Map<string, string>()
    for (const part of s.split(';')) {
      const idx = part.indexOf('=')
      if (idx <= 0) continue
      const k = part.slice(0, idx).trim().toLowerCase()
      const v = part.slice(idx + 1).trim()
      kv.set(k, v)
    }

    const isPg = kv.has('username') || kv.has('ssl mode') || kv.has('host')
    if (isPg) {
      return {
        engine: 'postgres',
        host: kv.get('host') || kv.get('server') || 'localhost',
        port: Number(kv.get('port')) || 5432,
        database: kv.get('database') || 'postgres',
        username: kv.get('username') || kv.get('user id') || 'postgres',
        password: kv.get('password') || '',
      }
    }

    const server = kv.get('server') || kv.get('data source') || 'localhost'
    let host = server
    let port = 1433
    if (server.includes(',')) {
      const [h, p] = server.split(',')
      host = h.trim()
      port = Number(p.trim()) || 1433
    }
    const winAuth =
      (kv.get('integrated security') || '').toLowerCase() === 'true' ||
      (kv.get('integrated security') || '').toLowerCase() === 'sspi' ||
      (kv.get('trusted_connection') || '').toLowerCase() === 'true'

    return {
      engine: 'mssql',
      host,
      port,
      database: kv.get('database') || kv.get('initial catalog') || 'master',
      username: kv.get('user id') || kv.get('uid') || kv.get('user') || '',
      password: kv.get('password') || kv.get('pwd') || '',
      useWindowsAuth: winAuth,
      encrypt: (kv.get('encrypt') || 'true').toLowerCase() !== 'false',
      trustServerCertificate:
        (kv.get('trustservercertificate') || 'true').toLowerCase() !== 'false',
    }
  }

  return null
}

export const CONNECTION_COLORS = [
  { label: L('Gökyüzü'), value: '#38bdf8' },
  { label: L('İndigo'), value: '#818cf8' },
  { label: L('Zümrüt'), value: '#34d399' },
  { label: L('Kehribar'), value: '#fbbf24' },
  { label: L('Mercan'), value: '#fb7185' },
  { label: L('Mor'), value: '#c084fc' },
  { label: L('Turkuaz'), value: '#2dd4bf' },
  { label: 'Slate', value: '#94a3b8' },
]

export function formatRelativeTime(iso?: string): string {
  if (!iso) return ''
  const diff = Math.max(0, Date.now() - new Date(iso).getTime())
  const sec = Math.floor(diff / 1000)
  if (sec < 60) return L('Az önce')
  const min = Math.floor(sec / 60)
  if (min < 60) return L('{0} dk önce', min)
  const hr = Math.floor(min / 60)
  if (hr < 24) return L('{0} sa önce', hr)
  const d = Math.floor(hr / 24)
  return L('{0} gün önce', d)
}

export function tryFormatJson(value: string): string | null {
  const t = value.trim()
  if (!(t.startsWith('{') || t.startsWith('['))) return null
  try {
    return JSON.stringify(JSON.parse(t), null, 2)
  } catch {
    return null
  }
}

export function engineLabel(engine: DbEngine): string {
  return ENGINES[engine].label
}

export function engineShort(engine: DbEngine): string {
  return ENGINES[engine].short
}
