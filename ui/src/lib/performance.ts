// Sunucu izlemenin Performans sekmesi: yalnızca sunucunun kendi istatistiklerini okur, hiçbir şeyi değiştirmez.
import { CellValue, DbEngine } from '../types/db'
import { dbQuery } from './dbQuery'
import { L } from '../i18n'

export interface Sample {
  /** ölçüm anı (ms) */
  at: number
  /** sunucu açıldığından beri artan sayaç; okunamıyorsa null */
  total: number | null
  running: number
  sessions: number
  /** başka oturumun kilidini bekleyenler; bilinmiyorsa null */
  blocked: number | null
}

export interface CpuPoint {
  minutesAgo: number
  value: number
}

export type TopOrder = 'cpu' | 'average' | 'count' | 'reads'

export interface TopQuery {
  database: string
  count: number
  totalMs: number
  averageMs: number
  reads: number
  last: string
  sql: string
}

const num = (v: CellValue): number | null => (v === null || v === undefined || v === '' || !Number.isFinite(Number(v)) ? null : Number(v))

const SAMPLE: Partial<Record<DbEngine, string>> = {
  mssql: `SELECT
  (SELECT MAX(cntr_value) FROM sys.dm_os_performance_counters WHERE counter_name = 'Batch Requests/sec'),
  (SELECT COUNT(*) FROM sys.dm_exec_requests r JOIN sys.dm_exec_sessions s ON s.session_id = r.session_id WHERE s.is_user_process = 1 AND r.session_id <> @@SPID),
  (SELECT COUNT(*) FROM sys.dm_exec_sessions WHERE is_user_process = 1),
  (SELECT COUNT(*) FROM sys.dm_exec_requests WHERE blocking_session_id > 0)`,
  postgres: `SELECT
  (SELECT SUM(xact_commit + xact_rollback) FROM pg_stat_database),
  (SELECT COUNT(*) FROM pg_stat_activity WHERE state = 'active' AND backend_type = 'client backend' AND pid <> pg_backend_pid()),
  (SELECT COUNT(*) FROM pg_stat_activity WHERE backend_type = 'client backend'),
  (SELECT COUNT(*) FROM pg_stat_activity WHERE wait_event_type = 'Lock')`,
}

export async function readSample(connectionId: string, database: string, engine: DbEngine): Promise<Sample> {
  if (engine === 'mysql') {
    const rows = await dbQuery(connectionId, database, `SHOW GLOBAL STATUS WHERE Variable_name IN ('Questions', 'Threads_running', 'Threads_connected')`)
    const value = (name: string) => num(rows.find((r) => String(r[0]).toLowerCase() === name)?.[1] ?? null)
    // okuyan bağlantının kendisi de "running" sayılır
    return { at: Date.now(), total: value('questions'), running: Math.max(0, (value('threads_running') ?? 1) - 1), sessions: value('threads_connected') ?? 0, blocked: null }
  }
  const [r] = await dbQuery(connectionId, database, SAMPLE[engine]!)
  return { at: Date.now(), total: num(r[0]), running: num(r[1]) ?? 0, sessions: num(r[2]) ?? 0, blocked: num(r[3]) }
}

/** İki ölçüm arasındaki saniyelik hız. Sayaç geri gittiyse sunucu yeniden başlamıştır: hız bilinmez. */
export function perSecond(before: Sample | undefined, now: Sample): number | null {
  if (!before || before.total === null || now.total === null || now.at <= before.at || now.total < before.total) return null
  return ((now.total - before.total) * 1000) / (now.at - before.at)
}

/** SQL Server son 1 saatin işlemci kullanımını dakikada bir kendisi kaydeder. */
export async function readCpu(connectionId: string, database: string): Promise<CpuPoint[]> {
  const rows = await dbQuery(
    connectionId,
    database,
    `SELECT TOP 60 (i.ms_ticks - b.[timestamp]) / 60000.0, b.x.value('(./Record/SchedulerMonitorEvent/SystemHealth/ProcessUtilization)[1]', 'int')
FROM (SELECT [timestamp], CONVERT(xml, record) AS x FROM sys.dm_os_ring_buffers
      WHERE ring_buffer_type = N'RING_BUFFER_SCHEDULER_MONITOR' AND record LIKE N'%<SystemHealth>%') b
CROSS JOIN sys.dm_os_sys_info i
ORDER BY b.[timestamp] DESC`
  )
  return rows.map((r) => ({ minutesAgo: Number(r[0]), value: Number(r[1]) })).reverse()
}

export function topSql(engine: DbEngine, order: TopOrder, postgres?: { schema: string; version: number }): string {
  if (engine === 'mssql') {
    const by = { cpu: 'total_worker_time', average: 'total_elapsed_time / execution_count', count: 'execution_count', reads: 'total_logical_reads' }[order]
    // önce 20 satır seçilir, metin yalnızca onlar için okunur
    return `SELECT DB_NAME(CONVERT(int, a.value)), q.execution_count, q.total_worker_time / 1000.0, q.total_elapsed_time / 1000.0 / q.execution_count,
  q.total_logical_reads / q.execution_count, CONVERT(varchar(19), q.last_execution_time, 120),
  SUBSTRING(t.text, q.statement_start_offset / 2 + 1, (CASE WHEN q.statement_end_offset < 0 THEN DATALENGTH(t.text) ELSE q.statement_end_offset END - q.statement_start_offset) / 2 + 1)
FROM (SELECT TOP 20 *, ${by} AS sira FROM sys.dm_exec_query_stats ORDER BY ${by} DESC) q
OUTER APPLY sys.dm_exec_sql_text(q.sql_handle) t
OUTER APPLY (SELECT value FROM sys.dm_exec_plan_attributes(q.plan_handle) WHERE attribute = 'dbid') a
ORDER BY q.sira DESC`
  }
  if (engine === 'postgres') {
    const time = postgres!.version >= 130000 ? 'exec_time' : 'time'
    const by = { cpu: `total_${time}`, average: `mean_${time}`, count: 'calls', reads: 'shared_blks_hit + s.shared_blks_read' }[order]
    return `SELECT d.datname, s.calls, s.total_${time}, s.mean_${time}, (s.shared_blks_hit + s.shared_blks_read) / GREATEST(s.calls, 1), NULL, s.query
FROM "${postgres!.schema.replace(/"/g, '""')}".pg_stat_statements s LEFT JOIN pg_database d ON d.oid = s.dbid
ORDER BY s.${by} DESC LIMIT 20`
  }
  const by = { cpu: 'SUM_TIMER_WAIT', average: 'AVG_TIMER_WAIT', count: 'COUNT_STAR', reads: 'SUM_ROWS_EXAMINED' }[order]
  return `SELECT SCHEMA_NAME, COUNT_STAR, SUM_TIMER_WAIT / 1000000000, AVG_TIMER_WAIT / 1000000000, SUM_ROWS_EXAMINED / COUNT_STAR, CAST(LAST_SEEN AS CHAR(19)), DIGEST_TEXT
FROM performance_schema.events_statements_summary_by_digest WHERE DIGEST_TEXT IS NOT NULL ORDER BY ${by} DESC LIMIT 20`
}

export async function readTop(connectionId: string, database: string, engine: DbEngine, order: TopOrder): Promise<TopQuery[]> {
  let postgres
  if (engine === 'postgres') {
    const [found] = await dbQuery(
      connectionId,
      database,
      `SELECT n.nspname, current_setting('server_version_num')::int FROM pg_extension e JOIN pg_namespace n ON n.oid = e.extnamespace WHERE e.extname = 'pg_stat_statements'`
    )
    if (!found) throw new Error(L('Sorgu istatistikleri için bu veritabanında pg_stat_statements eklentisi gerekir; sunucu yöneticisi kurabilir.'))
    postgres = { schema: String(found[0]), version: Number(found[1]) }
  }
  const rows = await dbQuery(connectionId, database, topSql(engine, order, postgres))
  return rows.map((r) => ({
    database: String(r[0] ?? ''),
    count: Number(r[1]),
    totalMs: Number(r[2]),
    averageMs: Number(r[3]),
    reads: Number(r[4]),
    last: String(r[5] ?? ''),
    sql: String(r[6] ?? '').trim(),
  }))
}

/** SQL Server'ın yetki hatasına ne yapılacağını ekler */
export function explainMonitorError(message: string): string {
  return /VIEW SERVER (PERFORMANCE |SECURITY )?STATE/i.test(message)
    ? `${message}\n${L('Bu bağlantının kullanıcısında sunucuyu izleme izni yok. Sunucu yöneticisi GRANT VIEW SERVER STATE TO [kullanıcı] komutuyla verebilir ya da izni olan başka bir bağlantı seçin.')}`
    : message
}
