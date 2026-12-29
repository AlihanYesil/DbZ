// Tüm veritabanının SQL yedeği: tablolar, veriler, sonra anahtarlar, fonksiyonlar ve view'lar.
import { ConnectionProfile } from '../types/db'
import { dbQuery } from './dbQuery'
import { pgCommentSql, pgExpressionIndexSql, pgSequenceSql, pgTypeSql } from './pgExtras'
import { sortByUse, Item } from './syncObjects'
import { dumpTableSql } from './tableOps'
import { listObjects, readModule, Endpoint, ObjectKind } from './transfer'
import { quoteIdent } from './utils'
import { L } from '../i18n'

export async function dumpDatabaseSql(
  conn: ConnectionProfile,
  database: string,
  withData: boolean,
  onProgress: (message: string) => void
): Promise<{ sql: string; warnings: string[] }> {
  const e = conn.engine
  const ep: Endpoint = { connectionId: conn.id, database, engine: e }
  const objects = await listObjects(ep)
  const tables = objects.filter((o) => o.kind === 'table')
  const statement = (sql: string) => (e === 'mssql' ? `${sql.trim()}\nGO` : `${sql.trim().replace(/;$/, '')};`)

  const out: string[] = [L('-- {0} yedeği', database)]
  const later: string[] = [] // yabancı anahtar ve trigger'lar veriden sonra
  const warnings: string[] = []

  if (e === 'mysql') out.push('SET FOREIGN_KEY_CHECKS = 0;')
  if (e === 'sqlite') out.push('PRAGMA foreign_keys = OFF;')
  for (const schema of new Set(objects.map((o) => o.schema))) {
    if (e === 'postgres' && schema !== 'public') out.push(statement(`CREATE SCHEMA IF NOT EXISTS ${quoteIdent(schema, e)}`))
    if (e === 'mssql' && schema !== 'dbo') out.push(statement(`IF SCHEMA_ID(N'${schema.replace(/'/g, "''")}') IS NULL EXEC(N'CREATE SCHEMA ${quoteIdent(schema, e).replace(/'/g, "''")}')`))
  }

  // tablolardan önce gerekenler: kendi türleri ve bir sütuna bağlı olmayan sıralar
  const rows = (sql: string) => dbQuery(conn.id, database, sql, 100000)
  if (e === 'postgres') {
    const early = [...(await rows(pgTypeSql)), ...(await rows(pgSequenceSql))]
    for (const schema of new Set(early.map((r) => String(r[0])))) {
      if (schema !== 'public') out.push(statement(`CREATE SCHEMA IF NOT EXISTS ${quoteIdent(schema, e)}`))
    }
    early.forEach((r) => out.push(statement(String(r[1]))))
  }

  for (const [i, table] of tables.entries()) {
    onProgress(L('Tablo {0} / {1}: {2}', i + 1, tables.length, table.name))
    out.push(await dumpTableSql({ conn, database, schema: table.schema, name: table.name }, withData, later))
  }
  out.push(...later)

  if (e !== 'sqlite') {
    const order = ['function', 'view', 'matview', 'procedure']
    const modules = objects.filter((o) => order.includes(o.kind)).sort((a, b) => order.indexOf(a.kind) - order.indexOf(b.kind))
    const items: Item[] = []
    for (const o of modules) {
      onProgress(`${o.kind}: ${o.name}`)
      try {
        const m = await readModule(ep, { kind: o.kind as ObjectKind, schema: o.schema, name: o.name })
        items.push({ ref: { engine: e, kind: o.kind, schema: o.schema, name: o.name } as Item['ref'], key: `${o.kind} ${o.name}`, defs: [m.create] })
      } catch (error) {
        warnings.push(`${o.schema}.${o.name}: ${(error as Error).message}`)
      }
    }
    // başka bir view'i ya da fonksiyonu kullanan nesne ondan sonra oluşturulur
    for (const item of sortByUse(items)) out.push(statement(item.defs[0]))
  } else {
    warnings.push(L('SQLite\'ta view\'lar yedeğe alınmaz; dosyanın kendisini kopyalamak tam yedektir.'))
  }

  if (e === 'postgres') (await rows(pgExpressionIndexSql)).forEach((r) => out.push(statement(String(r[0]))))
  if (e === 'postgres') (await rows(pgCommentSql)).forEach((r) => out.push(statement(String(r[0]))))
  if (e === 'mysql') out.push('SET FOREIGN_KEY_CHECKS = 1;')
  return { sql: out.join('\n\n') + '\n', warnings }
}
