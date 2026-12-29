// Veri profili: her sütun için doluluk, farklı değer, en küçük / en büyük, ortalama ve en sık değerler.
import { CellValue, DbEngine, QueryResult, ResultColumn } from '../types/db'
import { rpc } from './rpc'
import { dbQuery } from './dbQuery'
import { quoteIdent } from './utils'
import { L } from '../i18n'

export interface ColumnProfile {
  name: string
  type: string
  total: number
  filled: number
  distinct: number | null
  min: CellValue
  max: CellValue
  avg: CellValue
  top: { value: CellValue; count: number }[] | null
  error?: string
}

export interface ProfileTarget {
  connectionId: string
  engine: DbEngine
  database: string
  schema: string
  name: string
}

export const profileSource = (t: ProfileTarget) => `${quoteIdent(t.schema, t.engine)}.${quoteIdent(t.name, t.engine)}`

export async function profileColumns(t: ProfileTarget): Promise<ResultColumn[]> {
  const res = await rpc<QueryResult>('query.execute', {
    connectionId: t.connectionId,
    database: t.database,
    sql: `SELECT * FROM ${profileSource(t)} WHERE 1 = 0`,
    maxRows: 1,
    noHistory: true,
    requestId: `profile_${Date.now()}`,
  })
  if (!res.ok) throw new Error(res.error || L('Sütunlar okunamadı'))
  return res.columns
}

export function topValuesSql(engine: DbEngine, source: string, column: string): string {
  const body = `${column}, COUNT(*) FROM ${source} WHERE ${column} IS NOT NULL GROUP BY ${column} ORDER BY COUNT(*) DESC`
  if (engine === 'mssql') return `SELECT TOP 5 ${body}`
  return `SELECT ${body} ${engine === 'oracle' ? 'FETCH FIRST 5 ROWS ONLY' : 'LIMIT 5'}`
}

export async function profileColumn(t: ProfileTarget, column: ResultColumn): Promise<ColumnProfile> {
  const source = profileSource(t)
  const c = quoteIdent(column.name, t.engine)
  const run = (sql: string) => dbQuery(t.connectionId, t.database, sql)
  const out: ColumnProfile = { name: column.name, type: column.dataType, total: 0, filled: 0, distinct: null, min: null, max: null, avg: null, top: null }

  // Bazı türler (json, xml, bool, ntext…) MIN ya da DISTINCT kabul etmez: sorgu sadeleştirilerek yeniden denenir
  const attempts = [
    `SELECT COUNT(*), COUNT(${c}), COUNT(DISTINCT ${c}), MIN(${c}), MAX(${c}) FROM ${source}`,
    `SELECT COUNT(*), COUNT(${c}), COUNT(DISTINCT ${c}) FROM ${source}`,
    `SELECT COUNT(*), SUM(CASE WHEN ${c} IS NULL THEN 0 ELSE 1 END) FROM ${source}`,
  ]
  for (const sql of attempts) {
    try {
      const [row] = await run(sql)
      out.total = Number(row[0] ?? 0)
      out.filled = Number(row[1] ?? 0)
      out.distinct = row.length > 2 ? Number(row[2]) : null
      out.min = row[3] ?? null
      out.max = row[4] ?? null
      out.error = undefined
      break
    } catch (e) {
      out.error = (e as Error).message
    }
  }
  if (out.error) return out

  if (column.isNumeric && !column.isBoolean) {
    const value = t.engine === 'mssql' ? `CAST(${c} AS float)` : c
    out.avg = await run(`SELECT AVG(${value}) FROM ${source}`).then((r) => r[0]?.[0] ?? null, () => null)
  }
  if (out.distinct !== null && out.filled > 0) {
    out.top = await run(topValuesSql(t.engine, source, c)).then((r) => r.map((row) => ({ value: row[0], count: Number(row[1]) })), () => null)
  }
  return out
}
