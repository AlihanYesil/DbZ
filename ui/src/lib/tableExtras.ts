// Tablo yetkileri, veri sözlüğü ve test verisi üretme.
import { CellValue, DbEngine } from '../types/db'
import { dbQuery } from './dbQuery'
import { describeTable, fullType } from './tableDesign'
import { TableRef } from './tableOps'
import { Column, Table } from './transfer'
import { quoteIdent, sqlString } from './utils'
import { L } from '../i18n'

const run = (t: TableRef, sql: string) => dbQuery(t.conn.id, t.database, sql, 100000)
const lit = (s: string, e: DbEngine) => sqlString(s, e, e === 'mssql')
const qualified = (t: TableRef) => `${quoteIdent(t.schema, t.conn.engine)}.${quoteIdent(t.name, t.conn.engine)}`

/* ───────────── Yetkiler ───────────── */

export const PRIVILEGES = ['SELECT', 'INSERT', 'UPDATE', 'DELETE'] as const

export interface Grantee {
  key: string
  label: string
  /** GRANT ... TO sonrasına yazılacak ad */
  sql: string
  granted: string[]
}

export async function listGrants(t: TableRef): Promise<Grantee[]> {
  const e = t.conn.engine
  const users = new Map<string, Grantee>()
  const add = (key: string, label: string, sql: string) => users.set(key, { key, label, sql, granted: [] })
  let grants: CellValue[][]
  if (e === 'mssql') {
    const rows = await run(t, `SELECT name FROM sys.database_principals WHERE type IN ('S','U','G','R') AND (principal_id > 4 AND is_fixed_role = 0 OR name = 'public') ORDER BY name`)
    rows.forEach((r) => add(String(r[0]), String(r[0]), quoteIdent(String(r[0]), e)))
    grants = await run(
      t,
      `SELECT USER_NAME(grantee_principal_id), permission_name FROM sys.database_permissions WHERE class = 1 AND minor_id = 0 AND state IN ('G','W') AND major_id = OBJECT_ID(${lit(qualified(t), e)})`
    )
  } else if (e === 'postgres') {
    const rows = await run(t, `SELECT rolname FROM pg_roles WHERE rolname !~ '^pg_' AND NOT rolsuper ORDER BY rolname`)
    rows.forEach((r) => add(String(r[0]), String(r[0]), quoteIdent(String(r[0]), e)))
    add('PUBLIC', L('PUBLIC (herkes)'), 'PUBLIC')
    grants = await run(
      t,
      `SELECT grantee, privilege_type FROM information_schema.role_table_grants WHERE table_schema = ${lit(t.schema, e)} AND table_name = ${lit(t.name, e)}
       UNION SELECT grantee, privilege_type FROM information_schema.table_privileges WHERE table_schema = ${lit(t.schema, e)} AND table_name = ${lit(t.name, e)}`
    )
  } else if (e === 'mysql') {
    // information_schema GRANTEE biçimi: 'ad'@'host'
    const rows = await run(t, `SELECT CONCAT('''', user, '''@''', host, ''''), user, host FROM mysql.user WHERE user <> '' ORDER BY user, host`)
    rows.forEach((r) => add(String(r[0]), `${r[1]}@${r[2]}`, `${lit(String(r[1]), e)}@${lit(String(r[2]), e)}`))
    grants = await run(
      t,
      `SELECT grantee, privilege_type FROM information_schema.table_privileges WHERE table_schema = ${lit(t.schema, e)} AND table_name = ${lit(t.name, e)}`
    )
  } else throw new Error(L('Bu veritabanında yetki sistemi yok.'))

  for (const [grantee, privilege] of grants) {
    const user = users.get(String(grantee))
    const name = String(privilege).toUpperCase()
    if (user && !user.granted.includes(name)) user.granted.push(name)
  }
  return [...users.values()]
}

export function grantSql(t: TableRef, before: Grantee[], after: Record<string, string[]>): string[] {
  const target = t.conn.engine === 'mssql' ? `OBJECT::${qualified(t)}` : qualified(t)
  const out: string[] = []
  for (const user of before) {
    const next = after[user.key] ?? user.granted
    const give = PRIVILEGES.filter((p) => next.includes(p) && !user.granted.includes(p))
    const take = PRIVILEGES.filter((p) => !next.includes(p) && user.granted.includes(p))
    if (give.length) out.push(`GRANT ${give.join(', ')} ON ${target} TO ${user.sql}`)
    if (take.length) out.push(`REVOKE ${take.join(', ')} ON ${target} FROM ${user.sql}`)
  }
  return out
}

export async function applyGrants(t: TableRef, statements: string[]): Promise<void> {
  for (const s of statements) await run(t, s)
}

/* ───────────── Veri sözlüğü ───────────── */

async function comments(t: TableRef): Promise<{ table: string; columns: Map<string, string> }> {
  const e = t.conn.engine
  let rows: CellValue[][] = []
  if (e === 'mssql') {
    rows = await run(
      t,
      `SELECT c.name, CONVERT(nvarchar(max), p.value) FROM sys.extended_properties p LEFT JOIN sys.columns c ON c.object_id = p.major_id AND c.column_id = p.minor_id
       WHERE p.class = 1 AND p.name = 'MS_Description' AND p.major_id = OBJECT_ID(${lit(qualified(t), e)})`
    )
  } else if (e === 'postgres') {
    const id = `${lit(qualified(t), e)}::regclass`
    rows = await run(
      t,
      `SELECT NULL, obj_description(${id}, 'pg_class') UNION ALL SELECT attname, col_description(attrelid, attnum) FROM pg_attribute WHERE attrelid = ${id} AND attnum > 0 AND NOT attisdropped`
    )
  } else if (e === 'mysql') {
    const where = `table_schema = ${lit(t.schema, e)} AND table_name = ${lit(t.name, e)}`
    rows = await run(
      t,
      `SELECT NULL, table_comment FROM information_schema.tables WHERE ${where} UNION ALL SELECT column_name, column_comment FROM information_schema.columns WHERE ${where}`
    )
  }
  const columns = new Map<string, string>()
  let table = ''
  for (const [name, value] of rows) {
    if (value === null) continue
    if (name === null) table = String(value)
    else columns.set(String(name), String(value))
  }
  return { table, columns }
}

const html = (v: unknown) => String(v ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c] as string)
const htmlTable = (head: string[], rows: unknown[][]) =>
  `<table><tr>${head.map((h) => `<th>${html(h)}</th>`).join('')}</tr>${rows.map((r) => `<tr>${r.map((c) => `<td>${html(c)}</td>`).join('')}</tr>`).join('')}</table>`

export async function dataDictionary(t: TableRef): Promise<string> {
  const e = t.conn.engine
  const table = await describeTable(t)
  const notes = await comments(t)
  const primary = new Set(table.keys.find((k) => k.kind === 'primary')?.columns.map((c) => c.name))
  const references = (name: string) =>
    table.foreignKeys
      .filter((f) => f.columns.includes(name))
      .map((f) => `${f.refSchema}.${f.refTable}(${f.refColumns[f.columns.indexOf(name)] ?? ''})`)
      .join(', ')
  const title = `${t.schema}.${t.name}`
  const sections = [
    `<h1>${html(title)}</h1><p>${html(t.conn.name)} › ${html(t.database)}</p>${notes.table ? `<p>${html(notes.table)}</p>` : ''}`,
    L('<h2>Sütunlar</h2>{0}', htmlTable(
      ['#', L('Sütun'), L('Tip'), L('Boş olabilir'), L('Birincil anahtar'), L('Otomatik'), L('Varsayılan'), L('Başvuru'), L('Açıklama')],
      table.columns.map((c, i) => [
        i + 1,
        c.name,
        fullType(c, e),
        c.nullable ? L('Evet') : L('Hayır'),
        primary.has(c.name) ? L('Evet') : '',
        c.identity ? L('Evet') : '',
        c.defaultValue ?? (c.computed ? `= ${c.computed}` : ''),
        references(c.name),
        notes.columns.get(c.name) ?? '',
      ])
    )),
  ]
  if (table.keys.length) {
    sections.push(
      L('<h2>Anahtarlar ve index\'ler</h2>{0}', htmlTable(
        [L('Ad'), L('Tür'), L('Sütunlar')],
        table.keys.map((k) => [k.name, { primary: L('Birincil anahtar'), unique: L('Benzersiz'), index: 'Index' }[k.kind], k.columns.map((c) => c.name).join(', ')])
      ))
    )
  }
  if (table.foreignKeys.length) {
    sections.push(
      L('<h2>Foreign key\'ler</h2>{0}', htmlTable(
        [L('Ad'), L('Sütunlar'), L('Hedef'), L('Silinince'), L('Güncellenince')],
        table.foreignKeys.map((f) => [f.name, f.columns.join(', '), `${f.refSchema}.${f.refTable}(${f.refColumns.join(', ')})`, f.onDelete, f.onUpdate])
      ))
    )
  }
  return L('<!doctype html><html lang="tr"><meta charset="utf-8"><title>Veri sözlüğü: {0}</title>\n<style>body{font:14px system-ui,sans-serif;margin:32px;color:#222}table{border-collapse:collapse;margin-bottom:24px}th,td{border:1px solid #ccc;padding:5px 10px;text-align:left;vertical-align:top}th{background:#f2f2f2}</style>\n<body>{1}</body></html>', html(title), sections.join('\n'))
}

/* ───────────── Veri üretme ───────────── */

export type GenMode = 'random' | 'null' | 'default' | 'fixed'

export interface GenColumn {
  column: Column
  mode: GenMode
  value: string
  /** foreign key: başvurulan tablodaki değerler */
  choices: CellValue[] | null
  /** birincil anahtar / benzersiz sütun: tekrar etmeyen değer üretilir */
  unique: boolean
  next: number
  note: string
}

type Kind = 'int' | 'decimal' | 'float' | 'bool' | 'string' | 'date' | 'datetime' | 'time' | 'uuid' | 'year' | 'other'

function kindOf(c: Column): Kind {
  const t = c.type.toLowerCase()
  if (/^(bit(\(1\))?|bool|boolean|tinyint\(1\))$/.test(t)) return 'bool'
  if (t.includes('[]') || /interval|point|geometry|geography|binary|blob|bytea|image/.test(t)) return 'other'
  if (/int|serial/.test(t)) return 'int'
  if (/decimal|numeric|money/.test(t)) return 'decimal'
  if (/float|double|real/.test(t)) return 'float'
  if (/uniqueidentifier|uuid/.test(t)) return 'uuid'
  if (/datetime|timestamp/.test(t)) return t === 'timestamp' && c.computed !== null ? 'other' : 'datetime'
  if (t === 'date') return 'date'
  if (t.startsWith('time')) return 'time'
  if (t.startsWith('year')) return 'year'
  if (/char|text|clob|^$/.test(t)) return 'string'
  return 'other'
}

function maxLength(c: Column, e: DbEngine): number {
  const declared = /\((\d+)\)/.exec(c.type)?.[1]
  if (e !== 'mssql') return declared ? Number(declared) : 40
  if (c.length < 0) return 40
  return /^n(var)?char$/i.test(c.type) ? c.length / 2 : c.length
}

const INT_LIMIT: [RegExp, number][] = [[/tinyint/i, 127], [/smallint/i, 32767]]
const intLimit = (type: string) => INT_LIMIT.find(([re]) => re.test(type))?.[1] ?? 100000

export async function prepareGeneration(t: TableRef): Promise<{ table: Table; columns: GenColumn[] }> {
  const e = t.conn.engine
  const table = await describeTable(t)
  const columns: GenColumn[] = []
  const primary = table.keys.find((k) => k.kind === 'primary')
  for (const c of table.columns) {
    const gen: GenColumn = { column: c, mode: 'random', value: '', choices: null, unique: false, next: 1, note: '' }
    gen.unique = table.keys.some((k) => k.kind !== 'index' && k.columns.length === 1 && k.columns[0].name === c.name)
    const sqliteRowid = e === 'sqlite' && primary?.columns.length === 1 && primary.columns[0].name === c.name && /^integer$/i.test(c.type)
    if (c.computed !== null || c.identity || sqliteRowid || (e === 'mssql' && c.type === 'timestamp')) {
      gen.mode = 'default'
      gen.note = L('veritabanı üretir')
    }
    const fk = table.foreignKeys.find((f) => f.columns.length === 1 && f.columns[0] === c.name)
    if (fk && gen.mode === 'random') {
      const ref = quoteIdent(fk.refColumns[0], e)
      const from = `${quoteIdent(fk.refSchema, e)}.${quoteIdent(fk.refTable, e)}`
      const rows = await run(t, e === 'mssql' ? `SELECT DISTINCT TOP 1000 ${ref} FROM ${from}` : `SELECT DISTINCT ${ref} FROM ${from} LIMIT 1000`)
      gen.choices = rows.map((r) => r[0])
      gen.note = rows.length ? L('{0} tablosundan seçilir', fk.refTable) : L('{0} boş; önce oraya veri ekleyin', fk.refTable)
      if (!rows.length) gen.mode = c.nullable ? 'null' : 'random'
    } else if (gen.mode === 'random' && kindOf(c) === 'other') {
      gen.mode = c.nullable ? 'null' : c.defaultValue !== null ? 'default' : 'fixed'
      gen.note = L('bu tip için rastgele değer yok')
    }
    if (gen.unique && gen.mode === 'random' && (kindOf(c) === 'int' || kindOf(c) === 'decimal')) {
      const col = quoteIdent(c.name, e)
      gen.next = Number((await run(t, `SELECT COALESCE(MAX(${col}), 0) FROM ${qualified(t)}`))[0]?.[0] ?? 0) + 1
    }
    columns.push(gen)
  }
  return { table, columns }
}

const rand = (n: number) => Math.floor(Math.random() * n)
const pad = (n: number) => String(n).padStart(2, '0')
const randomDate = () => new Date(Date.now() - rand(730 * 86_400_000))
const day = (d: Date) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`
const clock = (d: Date) => `${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`
const WORDS = ['Ada', 'Deniz', 'Ege', 'Mert', 'Zeynep', 'Elif', 'Kaya', 'Yıldız', 'Demir', 'Çınar', 'Irmak', 'Toprak']

function randomValue(g: GenColumn, e: DbEngine, row: number): CellValue {
  const c = g.column
  if (g.choices?.length) return g.choices[g.unique ? row % g.choices.length : rand(g.choices.length)]
  switch (kindOf(c)) {
    case 'bool':
      return Math.random() < 0.5
    case 'int':
      return g.unique ? g.next + row : rand(Math.min(intLimit(c.type), 1000)) + 1
    case 'decimal': {
      const scale = e === 'mssql' ? c.scale : Number(/,(\d+)\)/.exec(c.type)?.[1] ?? 2)
      const precision = e === 'mssql' ? c.precision : Number(/\((\d+)/.exec(c.type)?.[1] ?? 10)
      if (g.unique) return g.next + row
      return Number((Math.random() * Math.min(10 ** Math.max(precision - scale, 0) - 1, 10000)).toFixed(Math.min(scale, 6)))
    }
    case 'float':
      return Number((Math.random() * 1000).toFixed(3))
    case 'uuid':
      return crypto.randomUUID()
    case 'date':
      return day(randomDate())
    case 'datetime': {
      const d = randomDate()
      return `${day(d)}${e === 'mssql' ? 'T' : ' '}${clock(d)}`
    }
    case 'time':
      return clock(randomDate())
    case 'year':
      return 2000 + rand(26)
    default: {
      const max = maxLength(c, e)
      if (g.unique) {
        const suffix = `${row.toString(36)}${Math.random().toString(36).slice(2, 7)}`
        return suffix.slice(0, max)
      }
      return `${WORDS[rand(WORDS.length)]} ${WORDS[rand(WORDS.length)]}`.slice(0, max)
    }
  }
}

function sqlValue(v: CellValue, e: DbEngine): string {
  if (v === null || v === undefined) return 'NULL'
  if (typeof v === 'boolean') return e === 'postgres' ? `'${v}'` : v ? '1' : '0'
  if (typeof v === 'number') return String(v)
  return lit(String(v), e)
}

export async function generateRows(t: TableRef, columns: GenColumn[], count: number, onProgress: (done: number) => void): Promise<void> {
  const e = t.conn.engine
  const used = columns.filter((g) => g.mode !== 'default')
  if (!used.length) throw new Error(L('Değer verilecek sütun yok.'))
  const empty = used.find((g) => g.mode === 'random' && g.choices && !g.choices.length)
  if (empty) throw new Error(`"${empty.column.name}": ${empty.note}`)
  const head = `INSERT INTO ${qualified(t)} (${used.map((g) => quoteIdent(g.column.name, e)).join(', ')}) VALUES\n`
  for (let done = 0; done < count; ) {
    const size = Math.min(500, count - done)
    const rows = Array.from({ length: size }, (_, i) => {
      const values = used.map((g) => (g.mode === 'null' ? 'NULL' : sqlValue(g.mode === 'fixed' ? g.value : randomValue(g, e, done + i), e)))
      return `(${values.join(', ')})`
    })
    await run(t, head + rows.join(',\n'))
    done += size
    onProgress(done)
  }
}
