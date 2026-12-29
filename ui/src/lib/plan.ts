// "Plan" düğmesi: sorguyu ÇALIŞTIRMADAN yürütme planını istemek için gönderilecek SQL.
import { DbEngine } from '../types/db'
import { splitSqlStatements } from './sqlStatements'
import { L } from '../i18n'

export type PlanRequest = { sql: string } | { error: string }

export function planRequest(engine: DbEngine, target: string): PlanRequest {
  // SQL Server'da SHOWPLAN açıkken sunucu hiçbir komutu çalıştırmaz; metin olduğu gibi gider
  if (engine === 'mssql') return { sql: target.trim() }

  const statements = splitSqlStatements(target)
  if (statements.length !== 1) return { error: L('Plan için tek bir sorgu seç.') }
  const sql = statements[0].text.trim()
  // EXPLAIN yalnızca ilk komutu kapsar; ayırıcı yanılırsa kalan komut çalışır. Bu yüzden ';' hiç kabul edilmez.
  if (sql.includes(';')) return { error: L('İçinde ";" olan sorgu için plan alınmıyor: ikinci komut çalışabilirdi.') }
  // "EXPLAIN" + "ANALYZE ..." sorguyu çalıştırır
  const bare = sql.replace(/\/\*[\s\S]*?\*\/|(--|#)[^\n]*/g, ' ').trim()
  if (/^(explain|analy[sz]e|describe|desc)\b/i.test(bare)) return { error: L('Sorguyu EXPLAIN / ANALYZE olmadan seç.') }

  // PostgreSQL ve MySQL JSON verir: görsel plan bundan çizilir
  const prefix = engine === 'postgres' ? 'EXPLAIN (FORMAT JSON)' : engine === 'sqlite' ? 'EXPLAIN QUERY PLAN' : engine === 'mysql' ? 'EXPLAIN FORMAT=JSON' : 'EXPLAIN'
  return { sql: `${prefix}\n${sql}` }
}
