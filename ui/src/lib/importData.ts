// İçe aktarma: değer dönüştürme, SQL üretimi ve çalıştırma. Yalnızca mevcut `query.execute` komutunu kullanır.
// Anahtar eşleştirmesi sunucuda yapılır (collation / tip dönüşümü veritabanının kurallarıyla).
import type { CellValue, DbEngine, QueryResult } from '../types/db'
import type { SheetCell } from './sheetRows'
import { quoteIdent, sqlString } from './utils'
import { valueProblem } from './values'
import { L } from '../i18n'

export type ImportMode = 'append' | 'update' | 'upsert' | 'appendNew' | 'delete' | 'copy'

export const MODES: { id: ImportMode; label: string; help: string; needsKey: boolean }[] = [
  { id: 'append', label: 'Append', help: L('Tüm satırları ekler.'), needsKey: false },
  { id: 'update', label: 'Update', help: L('Anahtarı eşleşen kayıtları günceller.'), needsKey: true },
  { id: 'upsert', label: 'Append/Update', help: L('Varsa günceller, yoksa ekler.'), needsKey: true },
  { id: 'appendNew', label: 'Append without update', help: L('Yalnızca hedefte olmayanları ekler.'), needsKey: true },
  { id: 'delete', label: 'Delete', help: L('Excel\'deki anahtarlarla eşleşen kayıtları siler.'), needsKey: true },
  { id: 'copy', label: 'Copy', help: L('Tablodaki tüm kayıtları siler, Excel\'i yazar.'), needsKey: false },
]

export interface ConvertOptions {
  dateOrder: 'DMY' | 'MDY' | 'YMD'
  decimalSymbol: '.' | ','
  emptyAsNull: boolean
  sqlite?: boolean
}

export interface TargetColumn {
  name: string
  dataType: string
  key: boolean
  identity: boolean
}

export interface Target {
  engine: DbEngine
  schema: string
  table: string
  columns: TargetColumn[] // yalnızca eşleştirilen sütunlar; satır değerleri aynı sırada
}

export interface ImportRow {
  row: number // Excel satır numarası
  values: CellValue[] // convert() çıktısı
}

export type ColumnKind = 'int' | 'number' | 'bool' | 'date' | 'datetime' | 'time' | 'binary' | 'text'

export function columnKind(dataType: string): ColumnKind {
  const t = dataType.toLowerCase()
  if (/^(bit$|bit\(1\)|bool|tinyint\(1\))/.test(t)) return 'bool'
  if (/^(tinyint|smallint|mediumint|int\b|integer|bigint|int[248]\b|serial|smallserial|bigserial)/.test(t)) return 'int'
  if (/^(decimal|numeric|money|smallmoney|float|real|double)/.test(t)) return 'number'
  if (t === 'date') return 'date'
  if (/^(datetime|smalldatetime|timestamp )|^timestamptz/.test(t) || /^timestamp\(\d\)/.test(t)) return 'datetime'
  if (/^time\b/.test(t)) return 'time'
  if (/^(binary|varbinary|image|bytea|rowversion|timestamp$|(tiny|medium|long)?blob)/.test(t)) return 'binary'
  return 'text'
}

function parseNumber(v: string | number | boolean, decimalSymbol: '.' | ','): string {
  if (typeof v === 'number') return String(v)
  if (typeof v === 'boolean') return v ? '1' : '0'
  const s = v.trim().replace(/[\s\u00a0]/g, '')
  const group = decimalSymbol === ',' ? '\\.' : ','
  const dec = decimalSymbol === ',' ? ',' : '\\.'
  const re = new RegExp(`^-?(\\d{1,3}(${group}\\d{3})+|\\d+)?(${dec}\\d*)?([eE][+-]?\\d+)?$`)
  if (!/\d/.test(s) || !re.test(s)) throw new Error(L('\'{0}\' sayı değil', v))
  return s.split(decimalSymbol === ',' ? '.' : ',').join('').replace(',', '.')
}

function parseDate(v: string, order: ConvertOptions['dateOrder']) {
  const s = v.trim()
  const time = String.raw`(?:(?:[ T]+)(\d{1,2}):(\d\d)(?::(\d\d)(?:[.,](\d+))?)?)?$`
  let y: string, m: string, d: string, rest: (string | undefined)[]
  const iso = new RegExp(String.raw`^(\d{4})[-./](\d{1,2})[-./](\d{1,2})` + time).exec(s)
  if (iso) [, y, m, d, ...rest] = iso
  else {
    const local = new RegExp(String.raw`^(\d{1,2})[-./](\d{1,2})[-./](\d{4})` + time).exec(s)
    if (!local || order === 'YMD') throw new Error(L('\'{0}\' tarih olarak okunamadı', v))
    const [, a, b, year, ...more] = local
    y = year
    ;[d, m] = order === 'DMY' ? [a, b] : [b, a]
    rest = more
  }
  const [h = '0', mi = '0', se = '0', fraction = ''] = rest
  const check = new Date(Date.UTC(+y, +m - 1, +d))
  if (check.getUTCMonth() !== +m - 1 || check.getUTCDate() !== +d || +h > 23 || +mi > 59 || +se > 59) {
    throw new Error(L('\'{0}\' geçerli bir tarih değil', v))
  }
  const p = (x: string) => x.padStart(2, '0')
  return { day: `${y}-${p(m)}-${p(d)}`, time: `${p(h)}:${p(mi)}:${p(se)}`, fraction }
}

/** Excel değerini sütunun tipine çevirir; yazılamayacaksa açıklayıcı hata fırlatır. */
export function convert(v: string | number | boolean | null, dataType: string, o: ConvertOptions): CellValue {
  if (v === null || v === undefined) return null
  const kind = columnKind(dataType)
  if (typeof v === 'string' && v.trim() === '' && (o.emptyAsNull || kind !== 'text')) return null

  let out: CellValue
  if (kind === 'int' || kind === 'number') out = parseNumber(v, o.decimalSymbol)
  else if (kind === 'bool') {
    const s = String(v).trim().toLocaleLowerCase('tr')
    if (['1', 'true', 'evet', 'yes', 'doğru', 't'].includes(s)) return true
    if (['0', 'false', 'hayır', 'no', 'yanlış', 'f'].includes(s)) return false
    throw new Error(L('\'{0}\' evet/hayır değeri değil', v))
  } else if (kind === 'date' || kind === 'datetime') {
    if (/offset|with time zone|timestamptz/i.test(dataType)) return String(v)
    const d = parseDate(String(v), o.dateOrder)
    // ISO biçimi sunucunun dil ayarından etkilenmez
    if (kind === 'date') return d.day
    const digits = /^(datetime2|timestamp)/i.test(dataType) ? 7 : /^datetime\(/i.test(dataType) ? 6 : 3
    // SQLite tarihleri metin saklar; alışılmış biçim boşlukludur
    return `${d.day}${o.sqlite ? ' ' : 'T'}${d.time}${d.fraction ? `.${d.fraction.slice(0, digits)}` : ''}`
  } else if (kind === 'binary') {
    // dışa aktarma ikili veriyi 0x… metni olarak yazar
    const hex = /^0x((?:[0-9a-f]{2})*)$/i.exec(String(v).trim())?.[1]
    if (hex === undefined) throw new Error(L('ikili veri 0x… biçiminde olmalı'))
    return `0x${hex}`
  } else out = String(v)

  const problem = valueProblem({ dataType } as never, out)
  if (problem) throw new Error(problem)
  return out
}

/** Yeni tablo için sütun tipi tahmini. Metin olarak saklanan sayılar (ör. 007) metin kalır. */
export function inferType(values: SheetCell[], engine: DbEngine): string {
  if (engine === 'mysql') {
    const t = inferType(values, 'mssql')
    const map: Record<string, string> = { bit: 'tinyint(1)', float: 'double', datetime2: 'datetime(6)', 'nvarchar(255)': 'varchar(255)', 'nvarchar(max)': 'longtext' }
    return map[t] ?? t
  }
  if (engine === 'sqlite') {
    const t = inferType(values, 'mssql')
    const map: Record<string, string> = { bit: 'boolean', int: 'integer', bigint: 'integer', float: 'real', datetime2: 'datetime' }
    return map[t] ?? (t.startsWith('decimal') ? 'numeric' : t.startsWith('nvarchar') ? 'text' : t)
  }
  const ms = engine === 'mssql'
  const used = values.filter((v) => v !== null && v !== '')
  if (used.length > 0) {
    if (used.every((v) => typeof v === 'boolean')) return ms ? 'bit' : 'boolean'
    if (used.every((v) => typeof v === 'number')) {
      const nums = used as number[]
      if (nums.every((n) => Number.isInteger(n))) {
        if (nums.every((n) => Math.abs(n) <= 2147483647)) return ms ? 'int' : 'integer'
        if (nums.every((n) => Number.isSafeInteger(n))) return 'bigint'
      }
      if (nums.some((n) => /e/i.test(String(n)))) return ms ? 'float' : 'double precision'
      const scale = Math.max(...nums.map((n) => String(n).split('.')[1]?.length ?? 0))
      if (scale > 10) return ms ? 'float' : 'double precision'
      const whole = Math.max(...nums.map((n) => String(Math.trunc(Math.abs(n))).length))
      return `${ms ? 'decimal' : 'numeric'}(${Math.min(38, Math.max(18, whole + scale))},${scale})`
    }
    const dates = used.map((v) => (v && typeof v === 'object' ? v.date : null))
    if (dates.every((d) => d !== null && /^\d{4}-/.test(d!))) {
      if (dates.every((d) => d!.length === 10)) return 'date'
      return ms ? 'datetime2' : 'timestamp without time zone'
    }
  }
  if (!ms) return 'text'
  const longest = used.reduce<number>((n, v) => Math.max(n, String(typeof v === 'object' && v ? v.date : v).length), 0)
  return longest <= 255 ? 'nvarchar(255)' : 'nvarchar(max)'
}

export const fullName = (t: Pick<Target, 'engine' | 'schema' | 'table'>) =>
  `${quoteIdent(t.schema, t.engine)}.${quoteIdent(t.table, t.engine)}`

export const textLiteral = (s: string, engine: DbEngine) =>
  engine === 'mssql' ? `N'${s.replace(/'/g, "''")}'` : sqlString(s, engine)

function literal(v: CellValue, col: TargetColumn, engine: DbEngine): string {
  if (v === null) return 'NULL'
  if (typeof v === 'boolean') return engine === 'mssql' ? (v ? '1' : '0') : v ? 'TRUE' : 'FALSE'
  const kind = columnKind(col.dataType)
  if (kind === 'int' || kind === 'number') return String(v)
  if (kind === 'binary') {
    const hex = String(v).slice(2)
    return engine === 'mssql' ? `0x${hex}` : engine === 'postgres' ? `'\\x${hex}'` : `X'${hex}'`
  }
  return textLiteral(String(v), engine)
}

export function createTableSql(t: Target): string {
  const cols = t.columns.map(
    (c) => `  ${quoteIdent(c.name, t.engine)} ${c.dataType}${c.key ? ' NOT NULL' : ' NULL'}`
  )
  const keys = t.columns.filter((c) => c.key).map((c) => quoteIdent(c.name, t.engine))
  if (keys.length) cols.push(`  PRIMARY KEY (${keys.join(', ')})`)
  return `CREATE TABLE ${fullName(t)} (\n${cols.join(',\n')}\n);`
}

function assertKeys(mode: ImportMode, t: Target) {
  if (MODES.find((m) => m.id === mode)!.needsKey && !t.columns.some((c) => c.key)) {
    throw new Error(L('Bu mod için en az bir anahtar sütun seçin.'))
  }
}

/** Tek transaction'lık SQL paketi; sonunda eklenen / güncellenen / silinen sayılarını döndürür. */
export function buildBatch(
  mode: ImportMode,
  t: Target,
  rows: ImportRow[],
  extra: { create?: boolean; clear?: boolean }
): string {
  assertKeys(mode, t)
  const e = t.engine
  const ms = e === 'mssql'
  const my = e === 'mysql'
  const table = fullName(t)
  const names = t.columns.map((c) => quoteIdent(c.name, e)).join(', ')
  const settable = t.columns.map((c, i) => ({ c, i })).filter(({ c }) => !c.key && !c.identity)
  if (mode === 'update' && settable.length === 0) throw new Error(L('Güncellenecek (anahtar dışı) sütun yok.'))

  const inserts = mode !== 'update' && mode !== 'delete'
  // MySQL auto_increment sütununa değer doğrudan yazılabilir
  const lite = e === 'sqlite'
  const identity = !my && !lite && inserts && t.columns.some((c) => c.identity)
  const overriding = identity && !ms ? ' OVERRIDING SYSTEM VALUE' : ''
  const count = (kind: 'i' | 'u' | 'd', sql: string) =>
    ms
      ? `${sql};\nSET @${kind} += @@ROWCOUNT;`
      : my
      ? `${sql};\nSET @${kind} = @${kind} + ROW_COUNT();`
      : lite
      ? `${sql};\nINSERT INTO _dbz_n SELECT '${kind}', changes();`
      : `WITH x AS (${sql} RETURNING 1) INSERT INTO _dbz_n SELECT '${kind}', count(*) FROM x;`

  const body: string[] = []
  if (extra.create) body.push(createTableSql(t))
  if (identity && ms) body.push(`SET IDENTITY_INSERT ${table} ON;`)
  if (extra.clear ?? mode === 'copy') body.push(count('d', `DELETE FROM ${table}`))

  for (const r of rows) {
    const values = r.values.map((v, i) => literal(v, t.columns[i], e))
    const where = t.columns
      .map((c, i) => (c.key ? `${quoteIdent(c.name, e)} = ${values[i]}` : ''))
      .filter(Boolean)
      .join(' AND ')
    const insert = `INSERT INTO ${table} (${names})${overriding} VALUES (${values.join(', ')})`
    // PostgreSQL'de SELECT içindeki sabitler metin sayılır; tip açıkça verilir
    const insertMissing = ms
      ? ''
      : my
      ? `INSERT INTO ${table} (${names}) SELECT ${values.join(', ')} FROM DUAL WHERE NOT EXISTS (SELECT 1 FROM ${table} WHERE ${where})`
      : lite
      ? `INSERT INTO ${table} (${names}) SELECT ${values.join(', ')} WHERE NOT EXISTS (SELECT 1 FROM ${table} WHERE ${where})`
      : `INSERT INTO ${table} (${names})${overriding} SELECT ${values
          .map((v, i) => `${v}::${t.columns[i].dataType.replace(/\([^)]*\)/, '')}`)
          .join(', ')} WHERE NOT EXISTS (SELECT 1 FROM ${table} WHERE ${where})`
    const update = `UPDATE ${table} SET ${settable
      .map(({ c, i }) => `${quoteIdent(c.name, e)} = ${values[i]}`)
      .join(', ')} WHERE ${where}`

    if (ms) body.push(`SET @r = ${r.row};`)
    // Hata olursa masaüstü tarafı bu değişkenden Excel satırını okur
    if (my) body.push(`SET @dbz_row = ${r.row};`)
    if (lite) body.push(`UPDATE _dbz_r SET r = ${r.row};`)
    if (mode === 'append' || mode === 'copy') body.push(count('i', insert))
    else if (mode === 'update') body.push(count('u', update))
    else if (mode === 'delete') body.push(count('d', `DELETE FROM ${table} WHERE ${where}`))
    else {
      if (mode === 'upsert' && settable.length) body.push(count('u', update))
      body.push(
        ms
          ? `IF NOT EXISTS (SELECT 1 FROM ${table} WHERE ${where})\nBEGIN\n${count('i', insert)}\nEND`
          : count('i', insertMissing)
      )
    }
  }

  if (identity && ms) body.push(`SET IDENTITY_INSERT ${table} OFF;`)
  if (identity && !ms) {
    for (const c of t.columns.filter((c) => c.identity)) {
      body.push(
        `DO $dbz$ BEGIN PERFORM setval(pg_get_serial_sequence(${textLiteral(table, e)}, ${textLiteral(c.name, e)}), GREATEST((SELECT max(${quoteIdent(c.name, e)}) FROM ${table}), 1)); END $dbz$;`
      )
    }
  }

  if (ms) {
    return [
      'SET NOCOUNT ON; SET XACT_ABORT ON;',
      'DECLARE @i int = 0, @u int = 0, @d int = 0, @r int = 0;',
      'BEGIN TRY',
      'BEGIN TRAN;',
      ...body,
      'COMMIT;',
      'END TRY',
      'BEGIN CATCH',
      'IF @@TRANCOUNT > 0 ROLLBACK;',
      "IF @r = 0 THROW;",
      `DECLARE @m nvarchar(2048) = CONCAT(N'${L('Excel satır')} ', @r, N': ', ERROR_MESSAGE());`,
      'THROW 50000, @m, 1;',
      'END CATCH;',
      'SELECT @i, @u, @d;',
    ].join('\n')
  }
  if (my) {
    return ['SET @i = 0, @u = 0, @d = 0, @dbz_row = NULL;', 'START TRANSACTION;', ...body, 'COMMIT;', 'SELECT @i, @u, @d;'].join('\n')
  }
  if (lite) {
    return [
      'BEGIN;',
      'DROP TABLE IF EXISTS temp._dbz_n; DROP TABLE IF EXISTS temp._dbz_r;',
      'CREATE TEMP TABLE _dbz_n (k text, n integer); CREATE TEMP TABLE _dbz_r (r integer); INSERT INTO _dbz_r VALUES (0);',
      ...body,
      "SELECT coalesce(sum(n) FILTER (WHERE k = 'i'), 0), coalesce(sum(n) FILTER (WHERE k = 'u'), 0), coalesce(sum(n) FILTER (WHERE k = 'd'), 0) FROM _dbz_n;",
      'COMMIT;',
    ].join('\n')
  }
  return [
    'BEGIN;',
    'DROP TABLE IF EXISTS _dbz_n;',
    'CREATE TEMP TABLE _dbz_n (k text, n bigint);',
    ...body,
    'COMMIT;',
    "SELECT coalesce(sum(n) FILTER (WHERE k = 'i'), 0), coalesce(sum(n) FILTER (WHERE k = 'u'), 0), coalesce(sum(n) FILTER (WHERE k = 'd'), 0) FROM _dbz_n;",
  ].join('\n')
}

export interface Counts {
  inserted: number
  updated: number
  deleted: number
  failed: number
}

export interface ImportHooks {
  execute: (sql: string) => Promise<QueryResult>
  log: (level: 'info' | 'ok' | 'warn' | 'error', message: string) => void
  progress: (done: number, total: number) => void
  cancelled: () => boolean
}

const CHUNK = 200

/**
 * continueOnError kapalı: her şey tek transaction, bir hata olursa hiçbir şey yazılmaz.
 * Açık: paketler halinde yazılır; hatalı paket satır satır yeniden denenir.
 */
export async function runImport(
  mode: ImportMode,
  t: Target,
  rows: ImportRow[],
  options: { create: boolean; continueOnError: boolean },
  hooks: ImportHooks
): Promise<Counts> {
  const counts: Counts = { inserted: 0, updated: 0, deleted: 0, failed: 0 }
  const send = async (sql: string) => {
    const res = await hooks.execute(sql)
    if (!res.ok) throw new Error(res.error || L('Sorgu başarısız'))
    const [i = 0, u = 0, d = 0] = (res.rows[0] ?? []).map(Number)
    counts.inserted += i
    counts.updated += u
    counts.deleted += d
  }

  // MySQL'de CREATE TABLE geri alınamaz; hata olursa yeni tablo silinir
  if (!options.continueOnError && t.engine === 'mysql' && options.create) {
    await send(createTableSql(t))
    try {
      await send(buildBatch(mode, t, rows, {}))
    } catch (e) {
      await hooks.execute(`DROP TABLE ${fullName(t)}`)
      throw e
    }
    hooks.progress(rows.length, rows.length)
    return counts
  }

  if (!options.continueOnError) {
    await send(buildBatch(mode, t, rows, { create: options.create }))
    hooks.progress(rows.length, rows.length)
    return counts
  }

  if (options.create || mode === 'copy') {
    await send(buildBatch(mode, t, [], { create: options.create }))
  }
  const part = (slice: ImportRow[]) => send(buildBatch(mode, t, slice, { clear: false }))

  for (let i = 0; i < rows.length; i += CHUNK) {
    if (hooks.cancelled()) {
      hooks.log('warn', L('İptal edildi; {0} satır işlendi, kalanı yazılmadı.', i))
      break
    }
    const slice = rows.slice(i, i + CHUNK)
    try {
      await part(slice)
    } catch {
      for (const row of slice) {
        if (hooks.cancelled()) break
        try {
          await part([row])
        } catch (e) {
          counts.failed++
          const message = (e as Error).message
          hooks.log('error', message.startsWith(L('Excel satır')) ? message : L('Excel satır {0}: {1}', row.row, message))
        }
      }
    }
    hooks.progress(Math.min(i + CHUNK, rows.length), rows.length)
  }
  return counts
}
