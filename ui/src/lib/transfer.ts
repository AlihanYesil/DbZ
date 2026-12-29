// Veritabanları arası aktarım. Yalnızca mevcut `query.execute` komutunu kullanır.
//
// Değerler kaynakta sunucu tarafında metne çevrilir (decimal(38), tarih, binary vb. kayıpsız kalsın),
// hedefe metin literali olarak yazılır. Her veri paketi tek transaction'dır.
import { CellValue, DbEngine, DbObjectInfo, QueryResult, SchemaInfo } from '../types/db'
import { rpc } from './rpc'
import { quoteIdent, sqlString } from './utils'
import {
  isMysqlBinary, mysqlCreateTable, mysqlModule, mysqlModuleExists, mysqlSelectExpr, mysqlToMssql, mysqlToPg,
  mysqlTriggers, readMysqlTable, toMysqlType, withoutCollation,
} from './transferMysql'
import { L, locale } from '../i18n'

export interface Endpoint {
  connectionId: string
  database: string
  engine: DbEngine
}

export type ObjectKind = 'table' | 'view' | 'matview' | 'function' | 'procedure'

export interface TransferObject {
  kind: ObjectKind
  schema: string
  name: string
}

export interface TransferOptions {
  createTables: boolean
  copyData: boolean
  indexes: boolean
  foreignKeys: boolean
  triggers: boolean
  dropExisting: boolean
  continueOnError: boolean
}

export interface TransferProgress {
  step: string
  done: number
  total: number
  rows: number
}

export interface TransferHooks {
  log: (level: 'info' | 'ok' | 'warn' | 'error', message: string) => void
  progress: (p: TransferProgress) => void
  cancelled: () => boolean
}

const PAGE = 500
const MAX_SQL = 1_500_000

class Cancelled extends Error {}

async function run(ep: Endpoint, sql: string, maxRows = 100000): Promise<CellValue[][]> {
  const res = await rpc<QueryResult>('query.execute', {
    connectionId: ep.connectionId,
    database: ep.database,
    sql,
    maxRows,
    requestId: `tr_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
  })
  if (!res.ok) throw new Error(res.error || L('Sorgu başarısız'))
  return res.rows
}

export async function listObjects(ep: Endpoint): Promise<DbObjectInfo[]> {
  const base = { connectionId: ep.connectionId, database: ep.database }
  const schemas = await rpc<SchemaInfo[]>('schema.schemas', base)
  const lists = await Promise.all(schemas.map((s) => rpc<DbObjectInfo[]>('schema.objects', { ...base, schema: s.name })))
  return lists.flat()
}

const str = (s: string, e: DbEngine) => (e === 'mssql' ? `N'${s.replace(/'/g, "''")}'` : sqlString(s, e))
const full = (schema: string, name: string, e: DbEngine) => `${quoteIdent(schema, e)}.${quoteIdent(name, e)}`
const on = (v: CellValue) => v === true || v === 1 || v === '1' || v === 't' || v === 'true'
const text = (v: CellValue) => (v === null || v === undefined ? '' : String(v))

/* ───────────────────────── Tablo bilgisi ───────────────────────── */

export interface Column {
  name: string
  type: string // temel tip adı (mssql) veya format_type çıktısı (pg)
  length: number
  precision: number
  scale: number
  nullable: boolean
  identity: '' | 'default' | 'always'
  seed: string
  increment: string
  computed: string | null
  persisted: boolean
  defaultValue: string | null
  collation: string | null
  /** yalnızca kullanıcının verdiği kısıtlama adı (SQL Server) */
  defaultName?: string | null
}

export interface Key {
  name: string
  kind: 'primary' | 'unique' | 'index'
  clustered: boolean
  columns: { name: string; desc: boolean }[]
  include: string[]
  filter: string | null
  definition: string | null // pg: hazır tanım
  constraintName?: string | null
}

export interface ForeignKey {
  name: string
  refSchema: string
  refTable: string
  columns: string[]
  refColumns: string[]
  onDelete: string
  onUpdate: string
  definition: string | null
}

export interface Table {
  columns: Column[]
  keys: Key[]
  foreignKeys: ForeignKey[]
  checks: { name: string; definition: string; constraintName?: string | null }[]
}

async function tableExists(ep: Endpoint, schema: string, name: string): Promise<boolean> {
  if (ep.engine === 'mysql') {
    const found = await run(ep, `SELECT COUNT(*) FROM information_schema.tables WHERE table_schema = ${str(schema, 'mysql')} AND table_name = ${str(name, 'mysql')}`)
    return Number(found[0][0]) > 0
  }
  const rows = await run(
    ep,
    ep.engine === 'mssql'
      ? `SELECT CASE WHEN OBJECT_ID(${str(full(schema, name, 'mssql'), 'mssql')}) IS NULL THEN 0 ELSE 1 END`
      : `SELECT CASE WHEN to_regclass(${str(full(schema, name, 'postgres'), 'postgres')}) IS NULL THEN 0 ELSE 1 END`
  )
  return on(rows[0][0])
}

async function readMssqlTable(ep: Endpoint, schema: string, name: string): Promise<Table> {
  const id = `OBJECT_ID(${str(full(schema, name, 'mssql'), 'mssql')})`

  const columns: Column[] = (
    await run(
      ep,
      `SELECT c.name, CASE WHEN t.is_user_defined = 1 AND t.is_assembly_type = 0 THEN TYPE_NAME(t.system_type_id) ELSE t.name END,
        c.max_length, c.precision, c.scale, c.is_nullable, c.is_identity,
        CONVERT(nvarchar(40), ic.seed_value), CONVERT(nvarchar(40), ic.increment_value),
        cc.definition, cc.is_persisted, dc.definition, c.collation_name, CASE WHEN dc.is_system_named = 0 THEN dc.name END
      FROM sys.columns c
      JOIN sys.types t ON t.user_type_id = c.user_type_id
      LEFT JOIN sys.identity_columns ic ON ic.object_id = c.object_id AND ic.column_id = c.column_id
      LEFT JOIN sys.computed_columns cc ON cc.object_id = c.object_id AND cc.column_id = c.column_id
      LEFT JOIN sys.default_constraints dc ON dc.object_id = c.default_object_id
      WHERE c.object_id = ${id} ORDER BY c.column_id`
    )
  ).map((r) => ({
    name: text(r[0]),
    type: text(r[1]),
    length: Number(r[2]),
    precision: Number(r[3]),
    scale: Number(r[4]),
    nullable: on(r[5]),
    identity: on(r[6]) ? 'default' : '',
    seed: text(r[7]),
    increment: text(r[8]),
    computed: r[9] === null ? null : text(r[9]),
    persisted: on(r[10]),
    defaultValue: r[11] === null ? null : text(r[11]),
    collation: r[12] === null ? null : text(r[12]),
    defaultName: r[13] === null ? null : text(r[13]),
  }))

  const keys: Key[] = []
  for (const r of await run(
    ep,
    `SELECT i.name, i.is_primary_key, i.is_unique_constraint, i.is_unique, i.type, c.name, ic.is_descending_key, ic.is_included_column, i.filter_definition,
      (SELECT k.name FROM sys.key_constraints k WHERE k.parent_object_id = i.object_id AND k.unique_index_id = i.index_id AND k.is_system_named = 0)
    FROM sys.indexes i
    JOIN sys.index_columns ic ON ic.object_id = i.object_id AND ic.index_id = i.index_id
    JOIN sys.columns c ON c.object_id = ic.object_id AND c.column_id = ic.column_id
    WHERE i.object_id = ${id} AND i.type IN (1, 2) AND i.is_hypothetical = 0
    ORDER BY i.index_id, ic.is_included_column, ic.key_ordinal, ic.index_column_id`
  )) {
    const [keyName, pk, uc, unique, type, col, desc, included, filter, constraintName] = r
    let key = keys.find((k) => k.name === keyName)
    if (!key) {
      key = {
        name: text(keyName),
        kind: on(pk) ? 'primary' : on(uc) || on(unique) ? 'unique' : 'index',
        clustered: Number(type) === 1,
        columns: [],
        include: [],
        filter: filter === null ? null : text(filter),
        // benzersiz index'ler kısıt değil index olarak oluşturulur
        definition: on(unique) && !on(pk) && !on(uc) ? 'index' : null,
        constraintName: constraintName === null ? null : text(constraintName),
      }
      keys.push(key)
    }
    if (on(included)) key.include.push(text(col))
    else key.columns.push({ name: text(col), desc: on(desc) })
  }

  const foreignKeys: ForeignKey[] = []
  for (const r of await run(
    ep,
    `SELECT fk.name, SCHEMA_NAME(rt.schema_id), rt.name, pc.name, rc.name, fk.delete_referential_action_desc, fk.update_referential_action_desc
    FROM sys.foreign_keys fk
    JOIN sys.foreign_key_columns f ON f.constraint_object_id = fk.object_id
    JOIN sys.tables rt ON rt.object_id = fk.referenced_object_id
    JOIN sys.columns pc ON pc.object_id = f.parent_object_id AND pc.column_id = f.parent_column_id
    JOIN sys.columns rc ON rc.object_id = f.referenced_object_id AND rc.column_id = f.referenced_column_id
    WHERE fk.parent_object_id = ${id} ORDER BY fk.name, f.constraint_column_id`
  )) {
    let fk = foreignKeys.find((k) => k.name === r[0])
    if (!fk) {
      fk = {
        name: text(r[0]),
        refSchema: text(r[1]),
        refTable: text(r[2]),
        columns: [],
        refColumns: [],
        onDelete: text(r[5]).replace(/_/g, ' '),
        onUpdate: text(r[6]).replace(/_/g, ' '),
        definition: null,
      }
      foreignKeys.push(fk)
    }
    fk.columns.push(text(r[3]))
    fk.refColumns.push(text(r[4]))
  }

  const checks = (await run(ep, `SELECT name, definition, is_system_named FROM sys.check_constraints WHERE parent_object_id = ${id}`)).map(
    (r) => ({ name: text(r[0]), definition: text(r[1]), constraintName: on(r[2]) ? null : text(r[0]) })
  )
  return { columns, keys, foreignKeys, checks }
}

async function readPgTable(ep: Endpoint, schema: string, name: string): Promise<Table> {
  const id = `${str(full(schema, name, 'postgres'), 'postgres')}::regclass`

  const columns: Column[] = (
    await run(
      ep,
      `SELECT a.attname, format_type(a.atttypid, a.atttypmod), a.attnotnull, a.attidentity::text, a.attgenerated::text,
        pg_get_expr(d.adbin, d.adrelid)
      FROM pg_attribute a
      LEFT JOIN pg_attrdef d ON d.adrelid = a.attrelid AND d.adnum = a.attnum
      WHERE a.attrelid = ${id} AND a.attnum > 0 AND NOT a.attisdropped ORDER BY a.attnum`
    )
  ).map((r) => {
    const expr = r[5] === null ? null : text(r[5])
    const serial = expr?.startsWith('nextval(') ?? false
    const generated = text(r[4]) === 's'
    const mod = /\(([\d,]+)\)/.exec(text(r[1]))?.[1].split(',').map(Number) ?? []
    return {
      name: text(r[0]),
      type: text(r[1]),
      length: mod[0] ?? -1,
      precision: mod[0] ?? 0,
      scale: mod[1] ?? 0,
      nullable: !on(r[2]),
      identity: text(r[3]) === 'a' ? 'always' : text(r[3]) === 'd' || serial ? 'default' : '',
      seed: '1',
      increment: '1',
      computed: generated ? expr : null,
      persisted: generated,
      defaultValue: serial || generated ? null : expr,
      collation: null,
    }
  })

  const keys: Key[] = []
  const foreignKeys: ForeignKey[] = []
  const checks: Table['checks'] = []

  for (const r of await run(
    ep,
    `SELECT con.conname, con.contype::text, pg_get_constraintdef(con.oid), fn.nspname, fc.relname,
      (SELECT string_agg(a.attname, chr(31) ORDER BY k.ord) FROM unnest(con.conkey) WITH ORDINALITY k(num, ord)
        JOIN pg_attribute a ON a.attrelid = con.conrelid AND a.attnum = k.num)
    FROM pg_constraint con
    LEFT JOIN pg_class fc ON fc.oid = con.confrelid
    LEFT JOIN pg_namespace fn ON fn.oid = fc.relnamespace
    WHERE con.conrelid = ${id} AND con.contype IN ('p', 'u', 'c', 'f') ORDER BY con.contype DESC`
  )) {
    const [conName, type, definition] = r.map(text)
    const cols = text(r[5]).split('\x1f').filter(Boolean)
    if (type === 'c') checks.push({ name: conName, definition })
    else if (type === 'f') {
      const refs = /REFERENCES [^(]+\(([^)]*)\)/.exec(definition)?.[1] ?? ''
      foreignKeys.push({
        name: conName,
        refSchema: text(r[3]),
        refTable: text(r[4]),
        columns: cols,
        refColumns: refs.split(',').map((c) => c.trim().replace(/^"|"$/g, '')),
        onDelete: /ON DELETE (CASCADE|SET NULL|SET DEFAULT|RESTRICT)/.exec(definition)?.[1] ?? 'NO ACTION',
        onUpdate: /ON UPDATE (CASCADE|SET NULL|SET DEFAULT|RESTRICT)/.exec(definition)?.[1] ?? 'NO ACTION',
        definition,
      })
    } else {
      keys.push({
        name: conName,
        kind: type === 'p' ? 'primary' : 'unique',
        clustered: type === 'p',
        columns: cols.map((c) => ({ name: c, desc: false })),
        include: [],
        filter: null,
        definition,
      })
    }
  }

  // Kısıtlara bağlı olmayan index'ler
  for (const r of await run(
    ep,
    `SELECT c.relname, pg_get_indexdef(i.indexrelid),
      (SELECT string_agg(a.attname, chr(31) ORDER BY k.ord) FROM unnest(i.indkey::int2[]) WITH ORDINALITY k(num, ord)
        JOIN pg_attribute a ON a.attrelid = i.indrelid AND a.attnum = k.num)
    FROM pg_index i JOIN pg_class c ON c.oid = i.indexrelid
    WHERE i.indrelid = ${id} AND NOT EXISTS (SELECT 1 FROM pg_constraint con WHERE con.conindid = i.indexrelid AND con.conrelid = i.indrelid)`
  )) {
    keys.push({
      name: text(r[0]),
      kind: 'index',
      clustered: false,
      columns: text(r[2]).split('\x1f').filter(Boolean).map((c) => ({ name: c, desc: false })),
      include: [],
      filter: null,
      definition: text(r[1]),
    })
  }
  return { columns, keys, foreignKeys, checks }
}

export const readTable = (ep: Endpoint, schema: string, name: string) =>
  ep.engine === 'mssql'
    ? readMssqlTable(ep, schema, name)
    : ep.engine === 'mysql'
    ? readMysqlTable((sql) => run(ep, sql), schema, name)
    : readPgTable(ep, schema, name)

function mapType(c: Column, from: DbEngine, to: DbEngine, inKey: boolean): string {
  if (from === to) return to === 'mssql' ? mssqlType(c) : c.type
  if (to === 'mysql') return toMysqlType(c, from, inKey)
  if (from === 'mysql') return to === 'mssql' ? mysqlToMssql(c, inKey) : mysqlToPg(c)
  return to === 'postgres' ? mssqlToPg(c) : pgToMssql(c, inKey)
}

/* ───────────────────────── Tip eşleme ve DDL ───────────────────────── */

export function mssqlType(c: Column): string {
  const t = c.type.toLowerCase()
  if (['varchar', 'char', 'varbinary', 'binary'].includes(t)) return `${t}(${c.length < 0 ? 'max' : c.length})`
  if (['nvarchar', 'nchar'].includes(t)) return `${t}(${c.length < 0 ? 'max' : c.length / 2})`
  if (['decimal', 'numeric'].includes(t)) return `${t}(${c.precision},${c.scale})`
  if (['datetime2', 'datetimeoffset', 'time'].includes(t)) return `${t}(${c.scale})`
  if (t === 'float') return `float(${c.precision})`
  if (t === 'timestamp') return 'binary(8)' // rowversion değeri korunamaz; ham bayt olarak saklanır
  return t
}

function mssqlToPg(c: Column): string {
  const t = c.type.toLowerCase()
  const fixed: Record<string, string> = {
    int: 'integer', bigint: 'bigint', smallint: 'smallint', tinyint: 'smallint', bit: 'boolean',
    money: 'numeric(19,4)', smallmoney: 'numeric(10,4)', float: 'double precision', real: 'real', date: 'date',
    datetime: 'timestamp', smalldatetime: 'timestamp', datetime2: 'timestamp', datetimeoffset: 'timestamptz',
    uniqueidentifier: 'uuid', xml: 'xml', binary: 'bytea', varbinary: 'bytea', image: 'bytea', timestamp: 'bytea',
  }
  if (fixed[t]) return fixed[t]
  if (t === 'time') return `time(${Math.min(c.scale, 6)})`
  if (t === 'decimal' || t === 'numeric') return `numeric(${c.precision},${c.scale})`
  if (t === 'varchar') return c.length < 0 ? 'text' : `varchar(${c.length})`
  if (t === 'nvarchar') return c.length < 0 ? 'text' : `varchar(${c.length / 2})`
  if (t === 'char') return `char(${c.length})`
  if (t === 'nchar') return `char(${c.length / 2})`
  return 'text'
}

function pgToMssql(c: Column, inKey: boolean): string {
  const t = c.type.toLowerCase()
  const unbounded = inKey ? 'nvarchar(450)' : 'nvarchar(max)'
  if (t.endsWith('[]')) return unbounded
  const base = t.replace(/\([\d,]+\)/, '')
  const fixed: Record<string, string> = {
    integer: 'int', bigint: 'bigint', smallint: 'smallint', boolean: 'bit', 'double precision': 'float', real: 'real',
    date: 'date', 'timestamp without time zone': 'datetime2(6)', 'timestamp with time zone': 'datetimeoffset(6)',
    'time without time zone': 'time(6)', uuid: 'uniqueidentifier', bytea: inKey ? 'varbinary(900)' : 'varbinary(max)',
    xml: 'xml', money: 'decimal(19,4)',
  }
  if (fixed[base]) return fixed[base]
  if (base === 'numeric') return c.precision ? `decimal(${Math.min(c.precision, 38)},${Math.min(c.scale, 38)})` : 'decimal(38,10)'
  if (base === 'character varying') return c.length > 0 && c.length <= 4000 ? `nvarchar(${c.length})` : unbounded
  if (base === 'character') return `nchar(${Math.min(Math.max(c.length, 1), 4000)})`
  return unbounded
}

/** keepNames: kısıtlama adları şema içinde tekildir; aynı şemaya kopya çıkarırken kapatılır. */
export function createTableSql(t: Table, from: DbEngine, to: DbEngine, schema: string, name: string, keepNames = true): string {
  const same = from === to
  const named = (constraint?: string | null) => (keepNames && same && to === 'mssql' && constraint ? `CONSTRAINT ${quoteIdent(constraint, to)} ` : '')
  const keyColumns = new Set(t.keys.flatMap((k) => k.columns.map((c) => c.name)))
  t.foreignKeys.forEach((f) => f.columns.forEach((c) => keyColumns.add(c)))

  const lines = t.columns.map((c) => {
    const col = quoteIdent(c.name, to)
    if (same && c.computed !== null) {
      return to === 'mssql'
        ? `${col} AS ${c.computed}${c.persisted ? ' PERSISTED' : ''}`
        : `${col} ${c.type} GENERATED ALWAYS AS (${c.computed}) STORED`
    }
    let type = mapType(c, from, to, keyColumns.has(c.name))
    if (same && to === 'mssql' && c.collation && !['xml', 'sysname'].includes(c.type)) type += ` COLLATE ${c.collation}`
    let identity = ''
    if (c.identity) {
      identity =
        to === 'mysql'
          ? ' AUTO_INCREMENT'
          : to === 'mssql'
          ? ` IDENTITY(${c.seed || 1},${c.increment || 1})`
          : ` GENERATED ${c.identity === 'always' ? 'ALWAYS' : 'BY DEFAULT'} AS IDENTITY`
    }
    const def = same && c.defaultValue !== null ? ` ${named(c.defaultName)}DEFAULT ${c.defaultValue}` : ''
    return `${col} ${type}${identity}${c.nullable ? ' NULL' : ' NOT NULL'}${def}`
  })

  for (const k of t.keys.filter((k) => k.kind !== 'index' && k.definition !== 'index')) {
    const label = k.kind === 'primary' ? 'PRIMARY KEY' : 'UNIQUE'
    const cols = k.columns.map((c) => quoteIdent(c.name, to) + (to === 'mssql' && c.desc ? ' DESC' : '')).join(', ')
    const cluster = to === 'mssql' ? (from === 'mssql' && !k.clustered ? ' NONCLUSTERED' : k.kind === 'primary' ? ' CLUSTERED' : '') : ''
    lines.push(`${named(k.constraintName)}${label}${cluster} (${cols})`)
  }
  // MySQL auto_increment sütununun bir anahtarda olmasını ister
  if (to === 'mysql') {
    for (const c of t.columns.filter((c) => c.identity && !t.keys.some((k) => k.kind !== 'index' && k.columns[0]?.name === c.name))) {
      lines.push(`KEY (${quoteIdent(c.name, to)})`)
    }
  }
  if (same) t.checks.forEach((c) => lines.push(to === 'mssql' ? `${named(c.constraintName)}CHECK ${c.definition}` : c.definition))

  return `CREATE TABLE ${full(schema, name, to)} (\n  ${lines.join(',\n  ')}\n)`
}

/** Benzersiz olmayan / kısıt dışı index'ler. Oluşturulamıyorsa null. */
export function indexSql(k: Key, from: DbEngine, to: DbEngine, schema: string, name: string): string | null {
  if (k.columns.length === 0) return null
  if (from === 'postgres' && to === 'postgres') return k.definition
  if (from === 'postgres' && /\bWHERE\b|\bUSING (gin|gist|brin|hash)\b|\(\(/i.test(k.definition ?? '')) return null
  const unique = k.kind === 'unique' || /^CREATE UNIQUE/i.test(k.definition ?? '') ? 'UNIQUE ' : ''
  const cols = k.columns.map((c) => quoteIdent(c.name, to) + (c.desc ? ' DESC' : '')).join(', ')
  const include = k.include.length && to !== 'mysql' ? ` INCLUDE (${k.include.map((c) => quoteIdent(c, to)).join(', ')})` : ''
  const clustered = to === 'mssql' && from === 'mssql' && k.clustered ? 'CLUSTERED ' : ''
  const filter = from === to && k.filter ? ` WHERE ${k.filter}` : ''
  return `CREATE ${unique}${clustered}INDEX ${quoteIdent(k.name, to)} ON ${full(schema, name, to)} (${cols})${include}${filter}`
}

/* ───────────────────────── Veri ───────────────────────── */

const isBinary = (c: Column, e: DbEngine) =>
  e === 'mysql'
    ? isMysqlBinary(c)
    : e === 'mssql'
    ? ['binary', 'varbinary', 'image', 'timestamp', 'geography', 'geometry', 'hierarchyid'].includes(c.type.toLowerCase())
    : c.type === 'bytea'

export function selectExpr(c: Column, e: DbEngine): string {
  if (e === 'mysql') return mysqlSelectExpr(c)
  const col = quoteIdent(c.name, e)
  if (e === 'postgres') return `${col}::text`
  const t = c.type.toLowerCase()
  if (isBinary(c, e)) return `CONVERT(varchar(max), CAST(${col} AS varbinary(max)), 1)`
  if (t === 'float' || t === 'real') return `CONVERT(varchar(50), ${col}, 3)`
  if (t === 'money' || t === 'smallmoney') return `CONVERT(varchar(50), ${col}, 2)`
  if (['date', 'time', 'datetime', 'smalldatetime', 'datetime2', 'datetimeoffset'].includes(t)) return `CONVERT(varchar(40), ${col}, 126)`
  if (t === 'xml') return `CAST(${col} AS nvarchar(max))`
  return `CONVERT(nvarchar(max), ${col})`
}

export function literal(v: CellValue, src: Column, from: DbEngine, dst: Column, to: DbEngine): string {
  if (v === null || v === undefined) return 'NULL'
  let s = String(v)
  if (isBinary(src, from)) {
    const hex = s.replace(/^(0x|\\x)/i, '')
    return to === 'mssql' ? `0x${hex}` : to === 'mysql' ? `X'${hex}'` : `'\\x${hex}'`
  }
  if (from === 'postgres' && to !== 'postgres' && src.type === 'boolean') s = s === 'true' || s === 't' ? '1' : '0'
  if (to === 'mysql' && /date|time/i.test(src.type)) {
    // MySQL saat dilimi ekini ve 6 haneden uzun saniye kesrini kabul etmez
    s = s.replace(/(\.\d{6})\d+/, '$1')
    if (/offset|with time zone/i.test(src.type)) s = s.replace(/\s?([+-]\d\d(:?\d\d)?|Z)$/, '')
  }
  // MySQL bit sütununa tırnaklı '1' yazılamaz (metin baytı sayılır)
  if (to === 'mysql' && dst.type.startsWith('bit') && /^\d+$/.test(s)) return s
  // "+03" biçimindeki saat dilimini SQL Server kabul etmez
  if (from === 'postgres' && to === 'mssql' && src.type.includes('with time zone') && /[+-]\d\d$/.test(s)) s += ':00'
  if (to === 'mssql' && dst.type.toLowerCase() === 'sql_variant') return `CAST(${str(s, to)} AS nvarchar(4000))`
  return str(s, to)
}

async function copyRows(
  src: Endpoint,
  dst: Endpoint,
  obj: { schema: string; name: string; targetSchema: string },
  source: Table,
  onRows: (n: number) => void,
  hooks: TransferHooks
): Promise<number> {
  const target = await readTable(dst, obj.targetSchema, obj.name)
  const pairs = source.columns.flatMap((s) => {
    const t = target.columns.find((c) => c.name.toLowerCase() === s.name.toLowerCase())
    // hesaplanan ve rowversion sütunlarına değer yazılamaz
    if (!t || t.computed !== null || (dst.engine === 'mssql' && t.type === 'timestamp')) return []
    return [{ s, t }]
  })
  if (pairs.length === 0) throw new Error(L('Kaynak ve hedefte ortak sütun yok'))

  const pk = source.keys.find((k) => k.kind === 'primary')
  const order = pk
    ? pk.columns.map((c) => quoteIdent(c.name, src.engine)).join(', ')
    : src.engine === 'mssql'
    ? '%%physloc%%'
    : src.engine === 'mysql'
    ? ''
    : 'ctid'
  const select = `SELECT ${pairs.map((p, i) => `${selectExpr(p.s, src.engine)} AS c${i}`).join(', ')} FROM ${full(obj.schema, obj.name, src.engine)}${order ? ` ORDER BY ${order}` : ''}`

  const table = full(obj.targetSchema, obj.name, dst.engine)
  const identity = pairs.some((p) => p.t.identity)
  const overriding = dst.engine === 'postgres' && pairs.some((p) => p.t.identity === 'always') ? ' OVERRIDING SYSTEM VALUE' : ''
  const head = `INSERT INTO ${table} (${pairs.map((p) => quoteIdent(p.t.name, dst.engine)).join(', ')})${overriding} VALUES\n`

  const write = async (values: string[]) => {
    const insert = head + values.join(',\n') + ';'
    if (dst.engine === 'postgres') return run(dst, `BEGIN;\n${insert}\nCOMMIT;`)
    // NO_AUTO_VALUE_ON_ZERO: kaynaktaki 0 değeri yeni numaraya çevrilmesin
    if (dst.engine === 'mysql') {
      return run(dst, `SET SESSION sql_mode = CONCAT(@@sql_mode, ',NO_AUTO_VALUE_ON_ZERO');\nSTART TRANSACTION;\n${insert}\nCOMMIT;`)
    }
    const open = identity ? `SET IDENTITY_INSERT ${table} ON;\n` : ''
    const close = identity ? `\nSET IDENTITY_INSERT ${table} OFF;` : ''
    return run(dst, `SET XACT_ABORT ON;\nBEGIN TRAN;\n${open}${insert}${close}\nCOMMIT;`)
  }

  let offset = 0
  for (;;) {
    if (hooks.cancelled()) throw new Cancelled()
    const page =
      src.engine === 'mssql'
        ? `${select} OFFSET ${offset} ROWS FETCH NEXT ${PAGE} ROWS ONLY`
        : `${select} LIMIT ${PAGE} OFFSET ${offset}`
    const rows = await run(src, page, PAGE)

    let batch: string[] = []
    let size = 0
    for (const row of rows) {
      const value = `(${row.map((v, i) => literal(v, pairs[i].s, src.engine, pairs[i].t, dst.engine)).join(', ')})`
      if (batch.length && size + value.length > MAX_SQL) {
        await write(batch)
        batch = []
        size = 0
      }
      batch.push(value)
      size += value.length
    }
    if (batch.length) await write(batch)

    offset += rows.length
    onRows(rows.length)
    if (rows.length < PAGE) break
  }

  // PostgreSQL identity sayacını aktarılan en büyük değerin sonrasına al
  if (dst.engine === 'postgres') {
    for (const { t } of pairs.filter((p) => p.t.identity)) {
      const col = quoteIdent(t.name, 'postgres')
      await run(
        dst,
        `SELECT setval(pg_get_serial_sequence(${str(table, 'postgres')}, ${str(t.name, 'postgres')}), max(${col})) FROM ${table} HAVING max(${col}) IS NOT NULL`
      )
    }
  }
  return offset
}

/* ───────────────────────── View / function / procedure / trigger ───────────────────────── */

const pgRoutineExists = (schema: string, name: string) =>
  `SELECT CASE WHEN EXISTS (SELECT 1 FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace WHERE n.nspname = ${str(schema, 'postgres')}
    AND (p.proname = ${str(name, 'postgres')} OR p.proname || '(' || pg_get_function_identity_arguments(p.oid) || ')' = ${str(name, 'postgres')})) THEN 1 ELSE 0 END`

interface Module {
  label: string
  exists: string
  drop: string
  create: string
}

export async function readModule(src: Endpoint, o: TransferObject): Promise<Module> {
  const e = src.engine
  const label = `${o.kind} ${o.schema}.${o.name}`
  if (e === 'mysql') {
    const kind = o.kind === 'procedure' || o.kind === 'function' ? o.kind : 'view'
    return {
      label,
      exists: '', // hedef veritabanına göre çağıran doldurur
      drop: `DROP ${kind.toUpperCase()} ${quoteIdent(o.name, e)}`,
      create: await mysqlModule((sql) => run(src, sql), kind, o.schema, o.name),
    }
  }
  if (e === 'mssql') {
    const name = full(o.schema, o.name, e)
    const rows = await run(src, `SELECT definition FROM sys.sql_modules WHERE object_id = OBJECT_ID(${str(name, e)})`)
    if (!rows[0]?.[0]) throw new Error(L('Tanım okunamadı (şifreli veya yetki yok)'))
    const keyword = o.kind === 'procedure' ? 'PROCEDURE' : o.kind === 'function' ? 'FUNCTION' : 'VIEW'
    return {
      label,
      exists: `SELECT CASE WHEN OBJECT_ID(${str(name, e)}) IS NULL THEN 0 ELSE 1 END`,
      drop: `DROP ${keyword} ${name}`,
      create: text(rows[0][0]),
    }
  }

  if (o.kind === 'view' || o.kind === 'matview') {
    const name = full(o.schema, o.name, e)
    const rows = await run(src, `SELECT pg_get_viewdef(${str(name, e)}::regclass, true)`)
    const keyword = o.kind === 'matview' ? 'MATERIALIZED VIEW' : 'VIEW'
    return {
      label,
      exists: `SELECT CASE WHEN to_regclass(${str(name, e)}) IS NULL THEN 0 ELSE 1 END`,
      drop: `DROP ${keyword} ${name}`,
      create: `CREATE ${keyword} ${name} AS ${text(rows[0][0])}`,
    }
  }

  const rows = await run(
    src,
    `SELECT pg_get_functiondef(p.oid), p.proname, pg_get_function_identity_arguments(p.oid), p.prokind::text
    FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
    WHERE n.nspname = ${str(o.schema, e)} AND p.prokind IN ('f', 'p')
      AND (p.proname = ${str(o.name, e)} OR p.proname || '(' || pg_get_function_identity_arguments(p.oid) || ')' = ${str(o.name, e)})`
  )
  if (!rows[0]) throw new Error(L('Tanım bulunamadı'))
  const [definition, proname, args, kind] = rows[0].map(text)
  const signature = `${full(o.schema, proname, e)}(${args})`
  return {
    label,
    exists: pgRoutineExists(o.schema, `${proname}(${args})`),
    drop: `DROP ${kind === 'p' ? 'PROCEDURE' : 'FUNCTION'} ${signature}`,
    create: definition,
  }
}

export async function readTriggers(src: Endpoint, schema: string, name: string): Promise<string[]> {
  if (src.engine === 'mysql') return mysqlTriggers((sql) => run(src, sql), schema, name)
  const sql =
    src.engine === 'mssql'
      ? `SELECT m.definition FROM sys.triggers t JOIN sys.sql_modules m ON m.object_id = t.object_id WHERE t.parent_id = OBJECT_ID(${str(full(schema, name, 'mssql'), 'mssql')})`
      : `SELECT pg_get_triggerdef(oid) FROM pg_trigger WHERE tgrelid = ${str(full(schema, name, 'postgres'), 'postgres')}::regclass AND NOT tgisinternal`
  return (await run(src, sql)).map((r) => text(r[0])).filter(Boolean)
}

/* ───────────────────────── Akış ───────────────────────── */

export const targetSchemaName = (schema: string, src: Endpoint, dst: Endpoint) => {
  const from = src.engine
  const to = dst.engine
  if (to === 'mysql') return dst.database // MySQL'de şema = veritabanı
  if (from === 'mysql') return to === 'mssql' ? 'dbo' : 'public'
  if (from === 'mssql' && to === 'postgres' && schema === 'dbo') return 'public'
  if (from === 'postgres' && to === 'mssql' && schema === 'public') return 'dbo'
  return schema
}

/** İki uç aynı veritabanıysa aktarım kaynağı bozabilir. */
export async function isSameDatabase(a: Endpoint, b: Endpoint): Promise<boolean> {
  if (a.engine !== b.engine) return false
  const sql =
    a.engine === 'mysql'
      ? `SELECT CONCAT(@@hostname, '|', @@port, '|', @@datadir, '|', DATABASE())`
      : a.engine === 'mssql'
      ? `SELECT CONCAT(@@SERVERNAME, '|', DB_NAME(), '|', (SELECT CONVERT(varchar(30), sqlserver_start_time, 126) FROM sys.dm_os_sys_info))`
      : `SELECT current_database() || '|' || pg_postmaster_start_time()::text`
  const fallback = `SELECT CONCAT(@@SERVERNAME, '|', DB_NAME())`
  const read = (ep: Endpoint) =>
    run(ep, sql).catch((e) => (ep.engine === 'mssql' ? run(ep, fallback) : Promise.reject(e)))
  const [x, y] = await Promise.all([read(a), read(b)])
  return x[0][0] === y[0][0]
}

/** "Hedefte varsa sil" seçildiğinde silinecek nesneler (onay için). */
export async function existingInTarget(src: Endpoint, dst: Endpoint, objects: TransferObject[]): Promise<string[]> {
  const out: string[] = []
  for (const o of objects) {
    const schema = targetSchemaName(o.schema, src, dst)
    let found: boolean
    if (dst.engine === 'mysql' && o.kind !== 'table') {
      found = Number((await run(dst, mysqlModuleExists(o.kind === 'matview' ? 'view' : o.kind, schema, o.name)))[0][0]) > 0
    } else if (dst.engine === 'postgres' && (o.kind === 'function' || o.kind === 'procedure')) {
      found = on((await run(dst, pgRoutineExists(schema, o.name)))[0][0])
    } else {
      found = await tableExists(dst, schema, o.name)
    }
    if (found) out.push(`${schema}.${o.name}`)
  }
  return out
}

export async function transfer(
  src: Endpoint,
  dst: Endpoint,
  objects: TransferObject[],
  options: TransferOptions,
  hooks: TransferHooks
): Promise<{ errors: number; rows: number; cancelled: boolean }> {
  const same = src.engine === dst.engine
  let errors = 0
  let totalRows = 0
  let done = 0

  const tables = objects
    .filter((o) => o.kind === 'table')
    .map((o) => ({ ...o, targetSchema: targetSchemaName(o.schema, src, dst) }))
  const others = objects.filter((o) => o.kind !== 'table')
  const total = tables.length + others.length
  const report = (step: string) => hooks.progress({ step, done, total, rows: totalRows })

  /** Adımı çalıştırır; hata olursa seçeneğe göre devam eder veya durur. */
  const step = async (label: string, action: () => Promise<void>): Promise<boolean> => {
    if (hooks.cancelled()) throw new Cancelled()
    report(label)
    try {
      await action()
      return true
    } catch (e) {
      if (e instanceof Cancelled) throw e
      errors++
      hooks.log('error', `${label}: ${(e as Error).message}`)
      if (!options.continueOnError) throw new Cancelled('stop')
      return false
    }
  }

  try {
    if (await isSameDatabase(src, dst)) throw new Error(L('Kaynak ve hedef aynı veritabanı olamaz.'))

    const meta = new Map<string, Table>()
    const key = (s: string, n: string) => `${s}.${n}`.toLowerCase()
    for (const t of tables) {
      await step(L('{0}.{1} yapısı okunuyor', t.schema, t.name), async () => {
        meta.set(key(t.schema, t.name), await readTable(src, t.schema, t.name))
      })
    }

    // Bağımlı olunan tablolar önce
    const ordered: typeof tables = []
    const seen = new Set<string>()
    const visit = (t: (typeof tables)[number]) => {
      const k = key(t.schema, t.name)
      if (seen.has(k)) return
      seen.add(k)
      for (const f of meta.get(k)?.foreignKeys ?? []) {
        const parent = tables.find((x) => key(x.schema, x.name) === key(f.refSchema, f.refTable))
        if (parent) visit(parent)
      }
      if (meta.has(k)) ordered.push(t)
    }
    tables.forEach(visit)

    const schemas = dst.engine === 'mysql' ? [] : [...ordered.map((t) => t.targetSchema), ...(same ? others.map((o) => o.schema) : [])]
    for (const schema of new Set(schemas)) {
      await step(L('{0} şeması', schema), async () => {
        await run(
          dst,
          dst.engine === 'mssql'
            ? `IF SCHEMA_ID(${str(schema, 'mssql')}) IS NULL EXEC(${str(`CREATE SCHEMA ${quoteIdent(schema, 'mssql')}`, 'mssql')})`
            : `CREATE SCHEMA IF NOT EXISTS ${quoteIdent(schema, 'postgres')}`
        )
      })
    }

    const skipped = new Set<string>()
    const created = new Set<string>()

    if (options.createTables) {
      const existing: typeof tables = []
      for (const t of ordered) {
        if (await tableExists(dst, t.targetSchema, t.name)) existing.push(t)
      }

      if (options.dropExisting) {
        // Önce silinecek tabloların kendi FK'leri kaldırılır, sonra tablolar ters sırayla silinir
        for (const t of existing) {
          await step(L('{0}.{1} foreign key\'leri kaldırılıyor', t.targetSchema, t.name), async () => {
            const target = await readTable(dst, t.targetSchema, t.name)
            for (const f of target.foreignKeys) {
              const what = dst.engine === 'mysql' ? 'FOREIGN KEY' : 'CONSTRAINT'
              await run(dst, `ALTER TABLE ${full(t.targetSchema, t.name, dst.engine)} DROP ${what} ${quoteIdent(f.name, dst.engine)}`)
            }
          })
        }
        for (const t of [...existing].reverse()) {
          const ok = await step(L('{0}.{1} siliniyor', t.targetSchema, t.name), async () => {
            await run(dst, `DROP TABLE ${full(t.targetSchema, t.name, dst.engine)}`)
          })
          if (!ok) skipped.add(key(t.schema, t.name))
        }
      } else {
        for (const t of existing) {
          skipped.add(key(t.schema, t.name))
          done++
          hooks.log('warn', L('{0}.{1} hedefte zaten var, atlandı', t.targetSchema, t.name))
        }
      }

      for (const t of ordered) {
        const k = key(t.schema, t.name)
        if (skipped.has(k)) continue
        const ok = await step(L('{0}.{1} oluşturuluyor', t.targetSchema, t.name), async () => {
          if (same && dst.engine === 'mysql') {
            const ddl = await mysqlCreateTable((sql) => run(src, sql), t.schema, t.name)
            // MySQL ↔ MariaDB arasında bilinmeyen collation olursa hedefin varsayılanı kullanılır
            await run(dst, ddl).catch((e: Error) => (/collation/i.test(e.message) ? run(dst, withoutCollation(ddl)) : Promise.reject(e)))
          } else {
            await run(dst, createTableSql(meta.get(k)!, src.engine, dst.engine, t.targetSchema, t.name))
          }
        })
        if (ok) created.add(k)
        else skipped.add(k)
      }
    }

    for (const t of ordered) {
      const k = key(t.schema, t.name)
      if (skipped.has(k)) continue
      let copied = 0
      const ok = options.copyData
        ? await step(L('{0}.{1} verisi aktarılıyor', t.schema, t.name), async () => {
            await copyRows(src, dst, t, meta.get(k)!, (n) => {
              copied += n
              totalRows += n
              report(L('{0}.{1}: {2} satır', t.schema, t.name, copied.toLocaleString(locale)))
            }, hooks)
          })
        : true
      done++
      if (ok) hooks.log('ok', `${t.targetSchema}.${t.name}${options.copyData ? L(': {0} satır', copied.toLocaleString(locale)) : L(' oluşturuldu')}`)
    }

    // MySQL → MySQL: index'ler tablo tanımıyla birlikte oluşturuldu
    if (options.indexes && !(same && dst.engine === 'mysql')) {
      for (const t of ordered.filter((t) => created.has(key(t.schema, t.name)))) {
        const table = meta.get(key(t.schema, t.name))!
        for (const k of table.keys.filter((k) => k.kind === 'index' || k.definition === 'index')) {
          const sql = indexSql(k, src.engine, dst.engine, t.targetSchema, t.name)
          if (!sql) {
            hooks.log('warn', L('{0}: {1} index\'i dönüştürülemedi, atlandı', t.name, k.name))
            continue
          }
          await step(`${t.name} index ${k.name}`, async () => {
            await run(dst, sql)
          })
        }
      }
    }

    if (options.foreignKeys) {
      for (const t of ordered.filter((t) => created.has(key(t.schema, t.name)))) {
        for (const f of meta.get(key(t.schema, t.name))!.foreignKeys) {
          await step(`${t.name} foreign key ${f.name}`, async () => {
            const refSchema = targetSchemaName(f.refSchema, src, dst)
            const list = (cols: string[]) => cols.map((c) => quoteIdent(c, dst.engine)).join(', ')
            const action = (a: string) => (a === 'RESTRICT' && dst.engine === 'mssql' ? 'NO ACTION' : a)
            await run(
              dst,
              `ALTER TABLE ${full(t.targetSchema, t.name, dst.engine)} ADD CONSTRAINT ${quoteIdent(f.name, dst.engine)} FOREIGN KEY (${list(f.columns)}) REFERENCES ${full(refSchema, f.refTable, dst.engine)} (${list(f.refColumns)}) ON DELETE ${action(f.onDelete)} ON UPDATE ${action(f.onUpdate)}`
            )
          })
        }
      }
    }

    if (others.length && !same) {
      done += others.length
      hooks.log('warn', L('View / function / procedure farklı veritabanı sistemleri arasında aktarılamaz ({0} nesne atlandı)', others.length))
    } else if (others.length) {
      const order: ObjectKind[] = ['function', 'view', 'matview', 'procedure']
      let pending: Module[] = []
      for (const o of [...others].sort((a, b) => order.indexOf(a.kind) - order.indexOf(b.kind))) {
        await step(L('{0}.{1} tanımı okunuyor', o.schema, o.name), async () => {
          const m = await readModule(src, o)
          if (dst.engine === 'mysql') m.exists = mysqlModuleExists(o.kind === 'matview' ? 'view' : o.kind, dst.database, o.name)
          if (on((await run(dst, m.exists))[0][0])) {
            if (!options.dropExisting) {
              done++
              hooks.log('warn', L('{0} hedefte zaten var, atlandı', m.label))
              return
            }
            await run(dst, m.drop)
          }
          pending.push(m)
        })
      }
      // Birbirine bağımlı nesneler için ilerleme olduğu sürece yeniden dene
      let progressed = true
      const failures = new Map<Module, string>()
      while (pending.length && progressed) {
        progressed = false
        for (const m of [...pending]) {
          if (hooks.cancelled()) throw new Cancelled()
          report(L('{0} oluşturuluyor', m.label))
          try {
            await run(dst, m.create)
            pending = pending.filter((x) => x !== m)
            progressed = true
            done++
            hooks.log('ok', m.label)
          } catch (e) {
            failures.set(m, (e as Error).message)
          }
        }
      }
      for (const m of pending) {
        errors++
        done++
        hooks.log('error', `${m.label}: ${failures.get(m)}`)
      }
    }

    // Trigger'lar veri yazıldıktan sonra eklenir
    if (options.triggers && same) {
      for (const t of ordered.filter((t) => created.has(key(t.schema, t.name)))) {
        await step(L('{0} trigger\'ları', t.name), async () => {
          for (const sql of await readTriggers(src, t.schema, t.name)) await run(dst, sql)
        })
      }
    }

    report(L('Tamamlandı'))
    return { errors, rows: totalRows, cancelled: false }
  } catch (e) {
    if (e instanceof Cancelled) {
      return { errors, rows: totalRows, cancelled: e.message !== 'stop' }
    }
    hooks.log('error', (e as Error).message)
    return { errors: errors + 1, rows: totalRows, cancelled: false }
  }
}
