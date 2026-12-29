// Tablo tasarımı: mevcut yapıyı okuma, yeni tablo ve değişiklik SQL'i.
import { DbEngine } from '../types/db'
import { columnDependencies, growsInPlace, ResizedColumn } from './columnDependencies'
import { dbQuery } from './dbQuery'
import { TableRef } from './tableOps'
import { mssqlType, readTable, Column, Table } from './transfer'
import { quoteIdent, sqlString } from './utils'
import { L } from '../i18n'

export interface DesignColumn {
  /** mevcut sütunun adı; yeni sütunda null */
  original: string | null
  name: string
  type: string
  nullable: boolean
  primary: boolean
  auto: boolean
  defaultValue: string
  /** hesaplanan sütun: yalnızca adı değişir ya da silinir */
  locked: boolean
}

export const TYPE_HINTS: Partial<Record<DbEngine, string[]>> = {
  mssql: ['int', 'bigint', 'bit', 'decimal(18,2)', 'nvarchar(50)', 'nvarchar(255)', 'nvarchar(max)', 'date', 'datetime2(3)', 'uniqueidentifier', 'varbinary(max)', 'float'],
  postgres: ['integer', 'bigint', 'boolean', 'numeric(18,2)', 'character varying(255)', 'text', 'date', 'timestamp without time zone', 'uuid', 'bytea', 'jsonb'],
  mysql: ['int', 'bigint', 'tinyint(1)', 'decimal(18,2)', 'varchar(255)', 'text', 'date', 'datetime', 'timestamp', 'blob', 'json'],
  sqlite: ['INTEGER', 'TEXT', 'REAL', 'NUMERIC', 'BLOB'],
}

const run = (t: TableRef, sql: string) => dbQuery(t.conn.id, t.database, sql, 100000)
const lit = (s: string, e: DbEngine) => sqlString(s, e, e === 'mssql')
const qualified = (t: TableRef, name = t.name) => `${quoteIdent(t.schema, t.conn.engine)}.${quoteIdent(name, t.conn.engine)}`

/** Aktarım kodu MySQL varsayılanlarını okumaz; tasarımcı okumazsa MODIFY onları siler. */
async function readMysqlDefaults(t: TableRef, table: Table): Promise<void> {
  const mariadb = /mariadb/i.test(String((await run(t, 'SELECT VERSION()'))[0]?.[0]))
  const rows = await run(
    t,
    `SELECT column_name, column_default, extra FROM information_schema.columns WHERE table_schema = ${lit(t.schema, 'mysql')} AND table_name = ${lit(t.name, 'mysql')}`
  )
  for (const [name, value, extra] of rows) {
    const column = table.columns.find((c) => c.name === name)
    if (!column || value === null) continue
    const raw = String(value)
    // MariaDB değeri SQL ifadesi olarak verir; MySQL ham değer verir
    if (mariadb) column.defaultValue = raw === 'NULL' ? null : raw
    else if (/^current_timestamp(\(\d*\))?$/i.test(raw) || /^b'[01]*'$/.test(raw)) column.defaultValue = raw
    else if (/DEFAULT_GENERATED/i.test(String(extra))) column.defaultValue = `(${raw})`
    else column.defaultValue = /^-?\d+(\.\d+)?$/.test(raw) && !/char|text|enum|set/.test(column.type) ? raw : lit(raw, 'mysql')
  }
}

/** Aktarım koduyla aynı yapı; SQLite için PRAGMA'lardan kurulur. */
export async function describeTable(t: TableRef): Promise<Table> {
  const e = t.conn.engine
  if (e !== 'sqlite') {
    const table = await readTable({ connectionId: t.conn.id, database: t.database, engine: e }, t.schema, t.name)
    if (e === 'mysql') await readMysqlDefaults(t, table)
    return table
  }

  const args = `${lit(t.name, e)}, ${lit(t.schema, e)}`
  const info = await run(t, `SELECT name, type, "notnull", dflt_value, pk, hidden FROM pragma_table_xinfo(${args})`)
  const columns: Column[] = info.map((r) => ({
    name: String(r[0]),
    type: String(r[1] ?? ''),
    length: -1,
    precision: 0,
    scale: 0,
    nullable: !Number(r[2]),
    identity: '',
    seed: '',
    increment: '',
    computed: Number(r[5]) > 1 ? '' : null,
    persisted: false,
    defaultValue: r[3] === null ? null : String(r[3]),
    collation: null,
  }))
  const primary = info.filter((r) => Number(r[4]) > 0).sort((a, b) => Number(a[4]) - Number(b[4]))
  const foreign = await run(t, `SELECT id, "table", "from", "to", on_delete, on_update FROM pragma_foreign_key_list(${args}) ORDER BY id, seq`)
  const foreignKeys: Table['foreignKeys'] = []
  for (const r of foreign) {
    let key = foreignKeys.find((f) => f.name === `fk_${r[0]}`)
    if (!key) {
      key = { name: `fk_${r[0]}`, refSchema: t.schema, refTable: String(r[1]), columns: [], refColumns: [], onDelete: String(r[4]), onUpdate: String(r[5]), definition: null }
      foreignKeys.push(key)
    }
    key.columns.push(String(r[2]))
    key.refColumns.push(String(r[3] ?? ''))
  }
  const keys: Table['keys'] = primary.length
    ? [{ name: 'PRIMARY', kind: 'primary', clustered: true, columns: primary.map((r) => ({ name: String(r[0]), desc: false })), include: [], filter: null, definition: null }]
    : []
  for (const r of await run(t, `SELECT name, "unique" FROM pragma_index_list(${args}) WHERE origin <> 'pk'`)) {
    const cols = await run(t, `SELECT name FROM pragma_index_info(${lit(String(r[0]), e)}, ${lit(t.schema, e)})`)
    keys.push({
      name: String(r[0]),
      kind: Number(r[1]) ? 'unique' : 'index',
      clustered: false,
      columns: cols.map((c) => ({ name: String(c[0] ?? '(ifade)'), desc: false })),
      include: [],
      filter: null,
      definition: null,
    })
  }
  return { columns, keys, foreignKeys, checks: [] }
}

export const fullType = (c: Column, e: DbEngine) => (e === 'mssql' ? (c.type === 'timestamp' ? 'timestamp' : mssqlType(c)) : c.type)

export function toDesign(table: Table, engine: DbEngine): DesignColumn[] {
  const primary = new Set(table.keys.find((k) => k.kind === 'primary')?.columns.map((c) => c.name))
  return table.columns.map((c) => ({
    original: c.name,
    name: c.name,
    type: fullType(c, engine),
    nullable: c.nullable,
    primary: primary.has(c.name),
    auto: c.identity !== '',
    defaultValue: c.defaultValue ?? '',
    locked: c.computed !== null || (engine === 'mssql' && c.type === 'timestamp'),
  }))
}

function columnDefinition(c: DesignColumn, e: DbEngine, inlineKey: boolean): string {
  const parts = [quoteIdent(c.name.trim(), e), c.type.trim()]
  if (c.auto) {
    if (e === 'mssql') parts.push('IDENTITY(1,1)')
    else if (e === 'postgres') parts.push('GENERATED BY DEFAULT AS IDENTITY')
    else if (e === 'mysql') parts.push('AUTO_INCREMENT')
  }
  parts.push(c.nullable && !c.primary ? 'NULL' : 'NOT NULL')
  if (c.defaultValue.trim()) parts.push(`DEFAULT ${c.defaultValue.trim()}`)
  if (inlineKey) parts.push('PRIMARY KEY')
  return parts.join(' ')
}

function validate(columns: DesignColumn[], e: DbEngine): void {
  if (!columns.length) throw new Error(L('En az bir sütun gerekli.'))
  const seen = new Set<string>()
  for (const c of columns) {
    const name = c.name.trim()
    if (!name) throw new Error(L('Sütun adı boş olamaz.'))
    if (seen.has(name.toLowerCase())) throw new Error(L('"{0}" sütunu iki kez var.', name))
    seen.add(name.toLowerCase())
    if (!c.type.trim() && e !== 'sqlite') throw new Error(L('"{0}" için tip seçilmedi.', name))
    if (c.auto && e === 'sqlite' && !(c.primary && /^integer$/i.test(c.type.trim()) && columns.filter((x) => x.primary).length === 1))
      throw new Error(L('SQLite\'ta otomatik artan yalnızca tek INTEGER birincil anahtardır.'))
  }
}

export function createSql(t: TableRef, columns: DesignColumn[]): string[] {
  const e = t.conn.engine
  validate(columns, e)
  const keys = columns.filter((c) => c.primary)
  // SQLite'ta INTEGER PRIMARY KEY yalnızca sütun üzerinde yazılınca otomatik artar
  const inline = e === 'sqlite' && keys.length === 1
  const lines = columns.map((c) => columnDefinition(c, e, inline && c.primary))
  if (keys.length && !inline) lines.push(`PRIMARY KEY (${keys.map((c) => quoteIdent(c.name.trim(), e)).join(', ')})`)
  return [`CREATE TABLE ${qualified(t)} (\n  ${lines.join(',\n  ')}\n)`]
}

/** Eski ve yeni tasarım arasındaki fark. Sıra: anahtar kaldır, sütun sil, değiştir, adlandır, ekle, anahtar kur. */
export async function alterSql(t: TableRef, table: Table, columns: DesignColumn[]): Promise<string[]> {
  const e = t.conn.engine
  validate(columns, e)
  const target = qualified(t)
  const id = (s: string) => quoteIdent(s, e)
  const before = toDesign(table, e)
  const kept = new Map(columns.filter((c) => c.original !== null).map((c) => [c.original as string, c]))

  const oldKey = before.filter((c) => c.primary).map((c) => c.original as string)
  const newKey = columns.filter((c) => c.primary)
  const keyChanged = oldKey.join('\n') !== newKey.map((c) => c.original ?? `+${c.name}`).join('\n')
  if (keyChanged && e === 'sqlite') throw new Error(L('SQLite\'ta birincil anahtar sonradan değiştirilemez.'))

  const constraints = new Map<string, string>()
  if (e === 'mssql') {
    const rows = await run(
      t,
      `SELECT c.name, d.name FROM sys.default_constraints d JOIN sys.columns c ON c.object_id = d.parent_object_id AND c.column_id = d.parent_column_id WHERE d.parent_object_id = OBJECT_ID(${lit(target, e)})`
    )
    rows.forEach((r) => constraints.set(String(r[0]), String(r[1])))
  }
  const extras = new Map<string, { extra: string; collation: string; comment: string }>()
  if (e === 'mysql') {
    const rows = await run(
      t,
      `SELECT column_name, extra, collation_name, column_comment FROM information_schema.columns WHERE table_schema = ${lit(t.schema, e)} AND table_name = ${lit(t.name, e)}`
    )
    rows.forEach((r) => extras.set(String(r[0]), { extra: String(r[1] ?? ''), collation: String(r[2] ?? ''), comment: String(r[3] ?? '') }))
  }
  // MySQL MODIFY/CHANGE sütunu baştan yazar; karşılaştırma kuralı, açıklama ve ON UPDATE korunur
  const mysqlDefinition = (c: DesignColumn) => {
    const x = extras.get(c.original as string)
    const sameType = before.find((b) => b.original === c.original)?.type === c.type
    let definition = columnDefinition(c, e, false)
    if (x?.collation && sameType) definition = definition.replace(c.type.trim(), () => `${c.type.trim()} COLLATE ${x.collation}`)
    const onUpdate = /on update \S+/i.exec(x?.extra ?? '')?.[0]
    if (onUpdate) definition += ` ${onUpdate}`
    if (x?.comment) definition += ` COMMENT ${lit(x.comment, e)}`
    return definition
  }

  const dropKey: string[] = []
  const drops: string[] = []
  const changes: string[] = []
  const renames: string[] = []
  const adds: string[] = []
  const addKey: string[] = []
  const resized: ResizedColumn[] = []
  const droppedColumns: string[] = []

  const primary = table.keys.find((k) => k.kind === 'primary')
  if (keyChanged && primary) dropKey.push(`ALTER TABLE ${target} ${e === 'mysql' ? 'DROP PRIMARY KEY' : `DROP CONSTRAINT ${id(primary.name)}`}`)

  for (const old of before) {
    const name = old.original as string
    const next = kept.get(name)
    const column = `ALTER TABLE ${target} ALTER COLUMN ${id(name)}`
    if (!next) {
      const constraint = constraints.get(name)
      if (constraint) drops.push(`ALTER TABLE ${target} DROP CONSTRAINT ${id(constraint)}`)
      drops.push(`ALTER TABLE ${target} DROP COLUMN ${id(name)}`)
      droppedColumns.push(name)
      continue
    }
    const newName = next.name.trim()
    const renamed = newName !== name
    const typeChanged = next.type.trim() !== old.type
    const nullable = next.nullable && !next.primary
    const nullChanged = nullable !== old.nullable
    const defaultChanged = next.defaultValue.trim() !== old.defaultValue.trim()
    const changed = typeChanged || nullChanged || defaultChanged
    if (old.locked && changed) throw new Error(L('"{0}" hesaplanan bir sütun; yalnızca adı değiştirilebilir.', name))

    if (e === 'mysql') {
      if (renamed || changed) {
        const definition = mysqlDefinition({ ...next, auto: old.auto })
        changes.push(`ALTER TABLE ${target} CHANGE COLUMN ${id(name)} ${definition}`)
      }
      continue
    }
    if (changed && e === 'sqlite') throw new Error(L('SQLite\'ta mevcut sütunun tipi, boşluğu ya da varsayılanı değiştirilemez.'))
    if (changed && e === 'mssql') {
      const constraint = constraints.get(name)
      if (constraint && (typeChanged || defaultChanged)) changes.push(`ALTER TABLE ${target} DROP CONSTRAINT ${id(constraint)}`)
      if (typeChanged || nullChanged) {
        resized.push({ name, inPlace: !nullChanged && growsInPlace(old.type, next.type) })
        const collation = table.columns.find((c) => c.name === name)?.collation
        const keep = collation && /char|text/i.test(next.type) && /char|text/i.test(old.type) ? ` COLLATE ${collation}` : ''
        changes.push(`${column} ${next.type.trim()}${keep} ${nullable ? 'NULL' : 'NOT NULL'}`)
      }
      if (next.defaultValue.trim() && (typeChanged || defaultChanged))
        changes.push(`ALTER TABLE ${target} ADD DEFAULT ${next.defaultValue.trim()} FOR ${id(name)}`)
    }
    if (changed && e === 'postgres') {
      if (typeChanged) changes.push(`${column} TYPE ${next.type.trim()} USING ${id(name)}::${next.type.trim()}`)
      if (nullChanged) changes.push(`${column} ${nullable ? 'DROP' : 'SET'} NOT NULL`)
      if (defaultChanged) changes.push(`${column} ${next.defaultValue.trim() ? `SET DEFAULT ${next.defaultValue.trim()}` : 'DROP DEFAULT'}`)
    }
    if (renamed) {
      renames.push(
        e === 'mssql'
          ? `EXEC sp_rename ${lit(`${target}.${id(name)}`, e)}, ${lit(newName, e)}, N'COLUMN'`
          : `ALTER TABLE ${target} RENAME COLUMN ${id(name)} TO ${id(newName)}`
      )
    }
  }

  for (const c of columns.filter((c) => c.original === null)) {
    adds.push(`ALTER TABLE ${target} ADD ${e === 'mssql' ? '' : 'COLUMN '}${columnDefinition(c, e, false)}`)
  }
  if (keyChanged && newKey.length) addKey.push(`ALTER TABLE ${target} ADD PRIMARY KEY (${newKey.map((c) => id(c.name.trim())).join(', ')})`)

  // bağımlılar yalnız SQL Server'da toplanır; adlandırmadan önce eski adlarla geri kurulur
  const bound = await columnDependencies((sql) => run(t, sql), target, resized, droppedColumns, keyChanged)

  return [...dropKey, ...bound.drop, ...drops, ...changes, ...bound.create, ...renames, ...adds, ...addKey]
}

/** SQL Server ve PostgreSQL'de tüm adımlar tek transaction'dır; MySQL ve SQLite adım adım uygular. */
export async function applySql(t: TableRef, statements: string[]): Promise<void> {
  const e = t.conn.engine
  if (e === 'mssql') {
    await run(t, `SET XACT_ABORT ON;\nBEGIN TRAN;\n${statements.map((s) => `EXEC(N'${s.replace(/'/g, "''")}');`).join('\n')}\nCOMMIT;`)
  } else if (e === 'postgres') {
    await run(t, `BEGIN;\n${statements.join(';\n')};\nCOMMIT;`)
  } else {
    for (const [i, s] of statements.entries()) {
      try {
        await run(t, s)
      } catch (err) {
        throw new Error(`${i ? L('İlk {0} adım uygulandı. ', i) : ''}${(err as Error).message}`)
      }
    }
  }
}
