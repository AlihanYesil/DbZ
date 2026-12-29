// Tablo düzeyindeki işlemler: silme, boşaltma, ad değiştirme, çoğaltma, SQL dökümü.
import { CellValue, ConnectionProfile, DbEngine } from '../types/db'
import { dbQuery } from './dbQuery'
import { createTableSql, indexSql, literal, readTable, readTriggers, selectExpr, Column, Endpoint, Table } from './transfer'
import { mysqlCreateTable } from './transferMysql'
import { quoteIdent, sqlString } from './utils'
import { L } from '../i18n'

export interface TableRef {
  conn: ConnectionProfile
  database: string
  schema: string
  name: string
}

const PAGE = 500

const qualified = (t: TableRef, name = t.name) => `${quoteIdent(t.schema, t.conn.engine)}.${quoteIdent(name, t.conn.engine)}`
const run = (t: TableRef, sql: string, maxRows = 100000) => dbQuery(t.conn.id, t.database, sql, maxRows)
const endpoint = (t: TableRef): Endpoint => ({ connectionId: t.conn.id, database: t.database, engine: t.conn.engine })
const lit = (s: string, engine: DbEngine) => sqlString(s, engine, engine === 'mssql')

export const dropTable = async (t: TableRef) => void (await run(t, `DROP TABLE ${qualified(t)}`))

/** Boşalt: satırlar silinir (trigger'lar çalışır, geri alma günlüğüne yazılır). */
export const emptyTable = async (t: TableRef) => void (await run(t, `DELETE FROM ${qualified(t)}`))

/** Kırp: tablo hızlıca sıfırlanır, sayaç da başa döner. SQLite'ta yoktur. */
export const truncateTable = async (t: TableRef) => void (await run(t, `TRUNCATE TABLE ${qualified(t)}`))

export async function renameTable(t: TableRef, newName: string): Promise<void> {
  const e = t.conn.engine
  if (e === 'mssql') await run(t, `EXEC sp_rename ${lit(qualified(t), e)}, ${lit(newName, e)}`)
  else if (e === 'mysql') await run(t, `RENAME TABLE ${qualified(t)} TO ${qualified(t, newName)}`)
  else await run(t, `ALTER TABLE ${qualified(t)} RENAME TO ${quoteIdent(newName, e)}`)
}

/** Değer yazılabilen sütunlar (hesaplanan ve rowversion hariç). */
const writable = (table: Table, engine: DbEngine) =>
  table.columns.filter((c) => c.computed === null && !(engine === 'mssql' && c.type === 'timestamp'))

const sqliteObjects = (t: TableRef) =>
  run(
    t,
    `SELECT type, sql FROM ${quoteIdent(t.schema, 'sqlite')}.sqlite_master WHERE tbl_name = ${lit(t.name, 'sqlite')} AND sql IS NOT NULL ORDER BY type = 'table' DESC`
  )

export async function duplicateTable(t: TableRef, newName: string, withData: boolean): Promise<void> {
  const e = t.conn.engine
  const source = qualified(t)
  const target = qualified(t, newName)

  if (e === 'sqlite') {
    const create = String((await sqliteObjects(t))[0]?.[1] ?? '')
    const renamed = create.replace(/^CREATE TABLE\s+("(?:[^"]|"")*"|`[^`]*`|\[[^\]]*\]|[^\s(]+)/i, () => `CREATE TABLE ${target}`)
    if (renamed === create) throw new Error(L('Tablo tanımı okunamadı.'))
    await run(t, renamed)
    if (withData) await run(t, `INSERT INTO ${target} SELECT * FROM ${source}`)
    return
  }

  const table = await readTable(endpoint(t), t.schema, t.name)
  if (e === 'mysql') await run(t, `CREATE TABLE ${target} LIKE ${source}`)
  else if (e === 'postgres') await run(t, `CREATE TABLE ${target} (LIKE ${source} INCLUDING ALL)`)
  else {
    await run(t, createTableSql(table, e, e, t.schema, newName, false))
    for (const k of table.keys.filter((k) => k.kind === 'index' || k.definition === 'index')) {
      const sql = indexSql(k, e, e, t.schema, newName)
      if (sql) await run(t, sql)
    }
  }
  if (!withData) return

  const columns = writable(table, e)
  const list = columns.map((c) => quoteIdent(c.name, e)).join(', ')
  const identity = columns.some((c) => c.identity)
  const overriding = e === 'postgres' && columns.some((c) => c.identity === 'always') ? ' OVERRIDING SYSTEM VALUE' : ''
  const insert = `INSERT INTO ${target} (${list})${overriding} SELECT ${list} FROM ${source}`
  await run(t, e === 'mssql' && identity ? `SET IDENTITY_INSERT ${target} ON;\n${insert};\nSET IDENTITY_INSERT ${target} OFF;` : insert)
  if (e === 'postgres') for (const c of columns.filter((c) => c.identity)) await run(t, sequenceSql(target, c))
}

const sequenceSql = (table: string, c: Column) => {
  const col = quoteIdent(c.name, 'postgres')
  return `SELECT setval(pg_get_serial_sequence(${lit(table, 'postgres')}, ${lit(c.name, 'postgres')}), max(${col})) FROM ${table} HAVING max(${col}) IS NOT NULL`
}

/** Sayfa sayfa okur; sıralama sayfaların çakışmamasını sağlar. */
async function eachPage(t: TableRef, table: Table, select: string, onPage: (rows: CellValue[][]) => void): Promise<void> {
  const e = t.conn.engine
  const pk = table.keys.find((k) => k.kind === 'primary')
  const order = pk
    ? pk.columns.map((c) => quoteIdent(c.name, e)).join(', ')
    : e === 'mssql'
    ? '%%physloc%%'
    : e === 'postgres'
    ? 'ctid'
    : ''
  const base = `${select}${order ? ` ORDER BY ${order}` : ''}`
  for (let offset = 0; ; offset += PAGE) {
    const rows = await run(
      t,
      e === 'mssql' ? `${base} OFFSET ${offset} ROWS FETCH NEXT ${PAGE} ROWS ONLY` : `${base} LIMIT ${PAGE} OFFSET ${offset}`,
      PAGE
    )
    if (rows.length) onPage(rows)
    if (rows.length < PAGE) return
  }
}

/** Tablonun aynı motorda yeniden kurulabilecek SQL betiği. */
/** later verilirse yabancı anahtar ve trigger'lar oraya yazılır (tüm veritabanı yedeği sona koyar). */
export async function dumpTableSql(t: TableRef, withData: boolean, later?: string[]): Promise<string> {
  const e = t.conn.engine
  // MySQL'de şema = veritabanı: betikte ad yazılırsa başka veritabanına yüklenen yedek kaynağa yazar
  const local = (schema: string, name: string) =>
    e === 'mysql' && schema === t.schema ? quoteIdent(name, e) : `${quoteIdent(schema, e)}.${quoteIdent(name, e)}`
  const target = local(t.schema, t.name)
  const out: string[] = [`-- ${t.database}.${t.schema}.${t.name} (${withData ? L('yapı ve veri') : L('yalnızca yapı')})`]
  // SQL Server'da her adım ayrı GO grubudur
  const add = (sql: string, list = out) => {
    const s = sql.trim()
    list.push(e === 'mssql' ? `${s}\nGO` : `${s.replace(/;$/, '')};`)
  }

  if (e === 'sqlite') {
    const objects = await sqliteObjects(t)
    add(String(objects[0]?.[1] ?? ''))
    if (withData) {
      const info = await run(t, `SELECT name FROM pragma_table_xinfo(${lit(t.name, e)}, ${lit(t.schema, e)}) WHERE hidden = 0`)
      const columns = info.map((r) => quoteIdent(String(r[0]), e))
      // quote() değeri doğrudan SQL literali olarak verir
      const select = `SELECT ${columns.map((c) => `quote(${c})`).join(', ')} FROM ${target}`
      for (let offset = 0; ; offset += PAGE) {
        const rows = await run(t, `${select} LIMIT ${PAGE} OFFSET ${offset}`, PAGE)
        if (rows.length) add(`INSERT INTO ${target} (${columns.join(', ')}) VALUES\n${rows.map((r) => `(${r.join(', ')})`).join(',\n')}`)
        if (rows.length < PAGE) break
      }
    }
    objects.slice(1).forEach((o) => add(String(o[1]), later))
    return out.join('\n\n') + '\n'
  }

  const ep = endpoint(t)
  const table = await readTable(ep, t.schema, t.name)
  if (e === 'mysql') {
    add("SET SESSION sql_mode = CONCAT(@@sql_mode, ',NO_AUTO_VALUE_ON_ZERO')")
    add(await mysqlCreateTable((sql) => run(t, sql), t.schema, t.name))
  } else add(createTableSql(table, e, e, t.schema, t.name))

  if (withData) {
    const columns = writable(table, e)
    const identity = columns.some((c) => c.identity)
    const overriding = e === 'postgres' && columns.some((c) => c.identity === 'always') ? ' OVERRIDING SYSTEM VALUE' : ''
    const head = `INSERT INTO ${target} (${columns.map((c) => quoteIdent(c.name, e)).join(', ')})${overriding} VALUES\n`
    const select = `SELECT ${columns.map((c, i) => `${selectExpr(c, e)} AS c${i}`).join(', ')} FROM ${qualified(t)}`
    await eachPage(t, table, select, (rows) => {
      const insert = head + rows.map((r) => `(${r.map((v, i) => literal(v, columns[i], e, columns[i], e)).join(', ')})`).join(',\n') + ';'
      add(e === 'mssql' && identity ? `SET IDENTITY_INSERT ${target} ON;\n${insert}\nSET IDENTITY_INSERT ${target} OFF;` : insert)
    })
    if (e === 'postgres') columns.filter((c) => c.identity).forEach((c) => add(sequenceSql(target, c)))
  }

  // MySQL'de index'ler CREATE TABLE içinde gelir
  if (e !== 'mysql') {
    for (const k of table.keys.filter((k) => k.kind === 'index' || k.definition === 'index')) {
      const sql = indexSql(k, e, e, t.schema, t.name)
      if (sql) add(sql)
    }
  }
  for (const f of table.foreignKeys) {
    const list = (cols: string[]) => cols.map((c) => quoteIdent(c, e)).join(', ')
    const action = (a: string) => (a === 'RESTRICT' && e === 'mssql' ? 'NO ACTION' : a)
    add(
      `ALTER TABLE ${target} ADD CONSTRAINT ${quoteIdent(f.name, e)} FOREIGN KEY (${list(f.columns)}) REFERENCES ${local(f.refSchema, f.refTable)} (${list(f.refColumns)}) ON DELETE ${action(f.onDelete)} ON UPDATE ${action(f.onUpdate)}`,
      later
    )
  }
  for (const trigger of await readTriggers(ep, t.schema, t.name)) add(trigger, later)
  return out.join('\n\n') + '\n'
}
