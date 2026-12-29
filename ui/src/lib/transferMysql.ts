// Transferin MySQL / MariaDB'ye özgü parçaları: tablo bilgisi, tip eşleme, DDL ve modül tanımları.
import type { CellValue, DbEngine } from '../types/db'
import { quoteIdent, sqlString } from './utils'
import type { Column, ForeignKey, Key, Table } from './transfer'
import { L } from '../i18n'

export type Run = (sql: string) => Promise<CellValue[][]>

const lit = (s: string) => sqlString(s, 'mysql')
const text = (v: CellValue) => (v === null || v === undefined ? '' : String(v))
const q = (s: string) => quoteIdent(s, 'mysql')

export async function readMysqlTable(run: Run, schema: string, name: string): Promise<Table> {
  const where = `table_schema = ${lit(schema)} AND table_name = ${lit(name)}`
  const columns: Column[] = (
    await run(
      `SELECT column_name, column_type, character_maximum_length, numeric_precision, numeric_scale, datetime_precision,
        is_nullable, extra FROM information_schema.columns WHERE ${where} ORDER BY ordinal_position`
    )
  ).map((r) => {
    const extra = text(r[7]).toLowerCase()
    const generated = /\b(virtual|stored) generated\b/.test(extra) || extra === 'virtual' || extra === 'persistent'
    return {
      name: text(r[0]),
      type: text(r[1]).toLowerCase(),
      length: r[2] === null ? -1 : Number(r[2]),
      precision: Number(r[3] ?? 0),
      scale: Number(r[4] ?? r[5] ?? 0),
      nullable: text(r[6]) === 'YES',
      identity: extra.includes('auto_increment') ? 'default' : '',
      seed: '1',
      increment: '1',
      computed: generated ? '' : null,
      persisted: false,
      defaultValue: null, // aynı sistemde SHOW CREATE kullanılır; farklı sistemde varsayılanlar taşınmaz
      collation: null,
    }
  })

  const keys: Key[] = []
  for (const r of await run(
    `SELECT index_name, non_unique, column_name, collation FROM information_schema.statistics WHERE ${where} ORDER BY index_name, seq_in_index`
  )) {
    const keyName = text(r[0])
    let key = keys.find((k) => k.name === keyName)
    if (!key) {
      const primary = keyName === 'PRIMARY'
      key = {
        name: keyName,
        kind: primary ? 'primary' : Number(r[1]) === 0 ? 'unique' : 'index',
        clustered: primary,
        columns: [],
        include: [],
        filter: null,
        definition: null,
      }
      keys.push(key)
    }
    if (r[2] !== null) key.columns.push({ name: text(r[2]), desc: text(r[3]) === 'D' })
  }

  const foreignKeys: ForeignKey[] = []
  for (const r of await run(
    `SELECT k.constraint_name, k.referenced_table_schema, k.referenced_table_name, k.column_name, k.referenced_column_name,
      rc.delete_rule, rc.update_rule
    FROM information_schema.key_column_usage k
    JOIN information_schema.referential_constraints rc
      ON rc.constraint_schema = k.constraint_schema AND rc.constraint_name = k.constraint_name AND rc.table_name = k.table_name
    WHERE k.table_schema = ${lit(schema)} AND k.table_name = ${lit(name)} AND k.referenced_table_name IS NOT NULL
    ORDER BY k.constraint_name, k.ordinal_position`
  )) {
    let fk = foreignKeys.find((k) => k.name === r[0])
    if (!fk) {
      fk = {
        name: text(r[0]),
        refSchema: text(r[1]),
        refTable: text(r[2]),
        columns: [],
        refColumns: [],
        onDelete: text(r[5]),
        onUpdate: text(r[6]),
        definition: null,
      }
      foreignKeys.push(fk)
    }
    fk.columns.push(text(r[3]))
    fk.refColumns.push(text(r[4]))
  }
  return { columns, keys, foreignKeys, checks: [] }
}

const parts = (c: Column) => ({ base: c.type.split(/[( ]/)[0], unsigned: c.type.includes('unsigned') })
const isBool = (c: Column) => c.type.startsWith('tinyint(1)') || c.type === 'bit(1)'

export const isMysqlBinary = (c: Column) => /^(binary|varbinary|(tiny|medium|long)?blob|geometry|point|polygon|linestring)/.test(c.type)

export function mysqlSelectExpr(c: Column): string {
  const col = q(c.name)
  if (isMysqlBinary(c)) return `HEX(${col})`
  const { base } = parts(c)
  if (base === 'bit') return `CAST(${col} + 0 AS CHAR)`
  if (base === 'float') return `CAST(${col} * 1E0 AS CHAR)`
  return `CAST(${col} AS CHAR)`
}

export function mysqlToMssql(c: Column, inKey: boolean): string {
  const { base, unsigned } = parts(c)
  if (isBool(c)) return 'bit'
  const unbounded = inKey ? 'nvarchar(450)' : 'nvarchar(max)'
  switch (base) {
    case 'tinyint': return unsigned ? 'tinyint' : 'smallint'
    case 'smallint': return unsigned ? 'int' : 'smallint'
    case 'mediumint': return 'int'
    case 'int': return unsigned ? 'bigint' : 'int'
    case 'bigint': return unsigned ? 'decimal(20,0)' : 'bigint'
    case 'decimal': return `decimal(${Math.min(c.precision, 38)},${Math.min(c.scale, 38)})`
    case 'float': return 'real'
    case 'double': return 'float'
    case 'bit': return 'bigint'
    case 'year': return 'smallint'
    case 'date': return 'date'
    case 'datetime':
    case 'timestamp': return `datetime2(${c.scale})`
    case 'time': return `time(${c.scale})`
    case 'uuid': return 'uniqueidentifier'
    case 'char': return `nchar(${Math.max(c.length, 1)})`
    case 'varchar': return c.length <= 4000 ? `nvarchar(${c.length})` : unbounded
    case 'enum':
    case 'set': return `nvarchar(${Math.max(c.length, 1)})`
  }
  if (isMysqlBinary(c)) return inKey ? 'varbinary(900)' : c.length > 0 && c.length <= 8000 ? `varbinary(${c.length})` : 'varbinary(max)'
  return unbounded
}

export function mysqlToPg(c: Column): string {
  const { base, unsigned } = parts(c)
  if (isBool(c)) return 'boolean'
  switch (base) {
    case 'tinyint': return 'smallint'
    case 'smallint': return unsigned ? 'integer' : 'smallint'
    case 'mediumint': return 'integer'
    case 'int': return unsigned ? 'bigint' : 'integer'
    case 'bigint': return unsigned ? 'numeric(20,0)' : 'bigint'
    case 'decimal': return `numeric(${c.precision},${c.scale})`
    case 'float': return 'real'
    case 'double': return 'double precision'
    case 'bit': return 'bigint'
    case 'year': return 'smallint'
    case 'date': return 'date'
    case 'datetime':
    case 'timestamp': return 'timestamp'
    case 'time': return `time(${c.scale})`
    case 'uuid': return 'uuid'
    case 'json': return 'jsonb'
    case 'char': return `char(${Math.max(c.length, 1)})`
    case 'varchar': return `varchar(${c.length})`
  }
  return isMysqlBinary(c) ? 'bytea' : 'text'
}

/** SQL Server veya PostgreSQL sütununun MySQL karşılığı. */
export function toMysqlType(c: Column, from: DbEngine, inKey: boolean): string {
  const t = c.type.toLowerCase()
  // uzun metinler satır boyutu sınırına takılmasın; anahtar sütunlar index'lenebilir kalsın
  const longText = inKey ? 'varchar(255)' : 'longtext'
  const longBlob = inKey ? 'varbinary(768)' : 'longblob'
  const varchar = (n: number) => (n > 0 && (n <= 1000 || (inKey && n <= 768)) ? `varchar(${n})` : n > 0 && n <= 16000 && !inKey ? 'text' : longText)
  const fraction = (n: number) => Math.min(Math.max(n, 0), 6)

  if (from === 'mssql') {
    const fixed: Record<string, string> = {
      int: 'int', bigint: 'bigint', smallint: 'smallint', tinyint: 'tinyint unsigned', bit: 'tinyint(1)',
      money: 'decimal(19,4)', smallmoney: 'decimal(10,4)', float: 'double', real: 'float', date: 'date',
      datetime: 'datetime(3)', smalldatetime: 'datetime', uniqueidentifier: 'char(36)', xml: 'longtext', timestamp: 'binary(8)',
    }
    if (fixed[t]) return fixed[t]
    if (t === 'datetime2' || t === 'datetimeoffset') return `datetime(${fraction(c.scale)})`
    if (t === 'time') return `time(${fraction(c.scale)})`
    if (t === 'decimal' || t === 'numeric') return `decimal(${c.precision},${Math.min(c.scale, 30)})`
    if (t === 'varchar' || t === 'nvarchar') return c.length < 0 ? longText : varchar(t === 'nvarchar' ? c.length / 2 : c.length)
    if (t === 'char' || t === 'nchar') {
      const n = t === 'nchar' ? c.length / 2 : c.length
      return n <= 255 ? `char(${n})` : varchar(n)
    }
    if (t === 'binary' && c.length <= 255) return `binary(${c.length})`
    if (t === 'varbinary' && c.length > 0 && c.length <= 1000) return `varbinary(${c.length})`
    if (['binary', 'varbinary', 'image'].includes(t)) return longBlob
    return longText
  }

  if (t.endsWith('[]')) return longText
  const base = t.replace(/\([\d,]+\)/, '')
  const fixed: Record<string, string> = {
    integer: 'int', bigint: 'bigint', smallint: 'smallint', boolean: 'tinyint(1)', 'double precision': 'double', real: 'float',
    date: 'date', 'timestamp without time zone': 'datetime(6)', 'timestamp with time zone': 'datetime(6)',
    'time without time zone': 'time(6)', uuid: 'char(36)', bytea: longBlob, money: 'decimal(19,4)', json: 'json', jsonb: 'json',
  }
  if (fixed[base]) return fixed[base]
  if (base === 'numeric') return c.precision ? `decimal(${Math.min(c.precision, 65)},${Math.min(c.scale, 30)})` : 'decimal(38,10)'
  if (base === 'character varying') return varchar(c.length)
  if (base === 'character') return c.length > 0 && c.length <= 255 ? `char(${c.length})` : varchar(c.length)
  return longText
}

/** Aynı sistemde tablo tanımı birebir alınır; foreign key'ler veri yazıldıktan sonra eklenir. */
export async function mysqlCreateTable(run: Run, schema: string, name: string): Promise<string> {
  const ddl = text((await run(`SHOW CREATE TABLE ${q(schema)}.${q(name)}`))[0][1])
  return ddl.replace(/,\s*\n\s*CONSTRAINT `(?:[^`]|``)*` FOREIGN KEY [^\n]*?(?=,?\n)/g, '')
}

export const withoutCollation = (ddl: string) => ddl.replace(/\s(COLLATE[ =]\w+)/gi, '')

const stripDefiner = (sql: string, database: string) =>
  sql.replace(/\sDEFINER=`(?:[^`]|``)*`@`(?:[^`]|``)*`/i, '').split(`${q(database)}.`).join('')

export async function mysqlModule(run: Run, kind: 'view' | 'procedure' | 'function', schema: string, name: string) {
  const keyword = kind.toUpperCase()
  const row = (await run(`SHOW CREATE ${keyword} ${q(schema)}.${q(name)}`))[0]
  const definition = text(row?.[kind === 'view' ? 1 : 2])
  if (!definition) throw new Error(L('Tanım okunamadı (yetki yok)'))
  return stripDefiner(definition, schema)
}

export const mysqlModuleExists = (kind: string, schema: string, name: string) =>
  kind === 'view'
    ? `SELECT COUNT(*) FROM information_schema.views WHERE table_schema = ${lit(schema)} AND table_name = ${lit(name)}`
    : `SELECT COUNT(*) FROM information_schema.routines WHERE routine_schema = ${lit(schema)} AND routine_name = ${lit(name)} AND routine_type = ${lit(kind.toUpperCase())}`

export async function mysqlTriggers(run: Run, schema: string, name: string): Promise<string[]> {
  const names = await run(
    `SELECT trigger_name FROM information_schema.triggers WHERE event_object_schema = ${lit(schema)} AND event_object_table = ${lit(name)}`
  )
  const out: string[] = []
  for (const [trigger] of names) {
    const row = (await run(`SHOW CREATE TRIGGER ${q(schema)}.${q(text(trigger))}`))[0]
    out.push(stripDefiner(text(row[2]), schema))
  }
  return out
}
