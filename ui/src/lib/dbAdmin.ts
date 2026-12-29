// Veritabanı düzeyindeki işlemler: düzenleme, silme, şema açma, bakım.
import { CellValue, ConnectionProfile, DbEngine } from '../types/db'
import { dbQuery } from './dbQuery'
import { rpc } from './rpc'
import { quoteIdent, sqlString } from './utils'
import { L } from '../i18n'

const SYSTEM: Partial<Record<DbEngine, string[]>> = {
  mssql: ['master', 'model', 'msdb', 'tempdb'],
  postgres: ['postgres', 'template0', 'template1'],
  mysql: ['mysql', 'information_schema', 'performance_schema', 'sys'],
}

export const isSystemDatabase = (engine: DbEngine, name: string) => (SYSTEM[engine] ?? []).includes(name.toLowerCase())

/** Silme / yeniden adlandırma hedefin dışındaki bir veritabanından yapılmalı. */
export function maintenanceDatabase(conn: ConnectionProfile, target: string): string {
  if (conn.engine === 'mssql') return 'master'
  if (conn.engine === 'mysql') return ''
  return conn.database && conn.database !== target ? conn.database : 'postgres'
}

// Havuzda bekleyen kendi bağlantılarımız işlemi engellemesin
const releasePools = (conn: ConnectionProfile) => {
  // sorgu sekmelerinin kalıcı bağlantıları da kapanır
  window.dispatchEvent(new CustomEvent('dbz-sessions-closed', { detail: conn.id }))
  return rpc('connections.disconnect', { id: conn.id })
}

export interface DatabaseSettings {
  name: string
  /** mssql: kurtarma modeli, pg: sahip, mysql: karakter kümesi */
  option: string
  choices: string[]
  /** yalnızca mysql */
  collation?: string
}

export async function readDatabaseSettings(conn: ConnectionProfile, database: string): Promise<DatabaseSettings> {
  const from = maintenanceDatabase(conn, database)
  const lit = sqlString(database, conn.engine, conn.engine === 'mssql')
  const first = (rows: CellValue[][]) => rows.map((r) => String(r[0]))
  if (conn.engine === 'mssql') {
    const rows = await dbQuery(conn.id, from, `SELECT recovery_model_desc FROM sys.databases WHERE name = ${lit}`)
    return { name: database, option: String(rows[0]?.[0] ?? ''), choices: ['FULL', 'BULK_LOGGED', 'SIMPLE'] }
  }
  if (conn.engine === 'postgres') {
    const owner = await dbQuery(conn.id, from, `SELECT pg_get_userbyid(datdba) FROM pg_database WHERE datname = ${lit}`)
    const roles = await dbQuery(conn.id, from, `SELECT rolname FROM pg_roles WHERE rolname !~ '^pg_' ORDER BY rolname`)
    return { name: database, option: String(owner[0]?.[0] ?? ''), choices: first(roles) }
  }
  const current = await dbQuery(
    conn.id,
    from,
    `SELECT DEFAULT_CHARACTER_SET_NAME, DEFAULT_COLLATION_NAME FROM information_schema.SCHEMATA WHERE SCHEMA_NAME = ${lit}`
  )
  const sets = await dbQuery(conn.id, from, 'SELECT CHARACTER_SET_NAME FROM information_schema.CHARACTER_SETS ORDER BY 1')
  return { name: database, option: String(current[0]?.[0] ?? ''), collation: String(current[0]?.[1] ?? ''), choices: first(sets) }
}

export async function saveDatabaseSettings(conn: ConnectionProfile, before: DatabaseSettings, after: DatabaseSettings): Promise<void> {
  const from = maintenanceDatabase(conn, before.name)
  const id = (s: string) => quoteIdent(s, conn.engine)
  const run = (sql: string) => dbQuery(conn.id, from, sql)

  if (conn.engine === 'mysql') {
    const word = (s: string) => {
      if (!/^\w+$/.test(s)) throw new Error(L('Geçersiz ad: {0}', s))
      return s
    }
    // karakter kümesi değiştiyse eski karşılaştırma kuralı geçersizdir; kümenin varsayılanı kullanılır
    const collate = after.collation && after.option === before.option ? ` COLLATE ${word(after.collation)}` : ''
    await run(`ALTER DATABASE ${id(before.name)} CHARACTER SET ${word(after.option)}${collate}`)
    return
  }

  if (after.option !== before.option) {
    if (conn.engine === 'mssql') await run(`ALTER DATABASE ${id(before.name)} SET RECOVERY ${after.option}`)
    else await run(`ALTER DATABASE ${id(before.name)} OWNER TO ${id(after.option)}`)
  }
  if (after.name === before.name) return
  await releasePools(conn)
  if (conn.engine === 'postgres') {
    await run(`ALTER DATABASE ${id(before.name)} RENAME TO ${id(after.name)}`)
    return
  }
  await run(`ALTER DATABASE ${id(before.name)} SET SINGLE_USER WITH ROLLBACK IMMEDIATE`)
  let current = before.name
  try {
    await run(`ALTER DATABASE ${id(before.name)} MODIFY NAME = ${id(after.name)}`)
    current = after.name
  } finally {
    await run(`ALTER DATABASE ${id(current)} SET MULTI_USER`)
  }
}

export async function dropDatabase(conn: ConnectionProfile, database: string): Promise<void> {
  const from = maintenanceDatabase(conn, database)
  const name = quoteIdent(database, conn.engine)
  const run = (sql: string) => dbQuery(conn.id, from, sql)
  await releasePools(conn)
  if (conn.engine === 'mssql') {
    await run(`ALTER DATABASE ${name} SET SINGLE_USER WITH ROLLBACK IMMEDIATE`)
    try {
      await run(`DROP DATABASE ${name}`)
    } catch (e) {
      await run(`ALTER DATABASE ${name} SET MULTI_USER`).catch(() => {})
      throw e
    }
  } else if (conn.engine === 'postgres') {
    try {
      await run(`DROP DATABASE ${name} WITH (FORCE)`)
    } catch (e) {
      // PostgreSQL 12 ve öncesi FORCE tanımaz
      if (!/syntax/i.test((e as Error).message)) throw e
      await run(`DROP DATABASE ${name}`)
    }
  } else await run(`DROP DATABASE ${name}`)
}

export async function createSchema(conn: ConnectionProfile, database: string, schema: string): Promise<void> {
  await dbQuery(conn.id, database, `CREATE SCHEMA ${quoteIdent(schema, conn.engine)}`)
}

export interface MaintenanceTask {
  label: string
  warning: string
  run: (conn: ConnectionProfile, database: string) => Promise<void>
}

const simple = (sql: (database: string) => string) => async (conn: ConnectionProfile, database: string) => {
  await dbQuery(conn.id, database, sql(quoteIdent(database, conn.engine)))
}

/** MySQL bakım komutları tablo tablo sonuç döndürür; hata satırları yakalanır. */
const mysqlTables = (command: 'ANALYZE' | 'OPTIMIZE' | 'CHECK') => async (conn: ConnectionProfile, database: string) => {
  const tables = await dbQuery(
    conn.id,
    database,
    `SELECT TABLE_NAME FROM information_schema.TABLES WHERE TABLE_SCHEMA = ${sqlString(database, 'mysql')} AND TABLE_TYPE = 'BASE TABLE'`
  )
  const errors: string[] = []
  for (const [table] of tables) {
    const rows = await dbQuery(conn.id, database, `${command} TABLE ${quoteIdent(String(table), 'mysql')}`)
    for (const r of rows) if (String(r[2]).toLowerCase() === 'error') errors.push(`${table}: ${r[3]}`)
  }
  if (errors.length) throw new Error(errors.join('\n'))
}

export function maintenanceTasks(engine: DbEngine): MaintenanceTask[] {
  const busy = L('Büyük veritabanlarında uzun sürebilir ve çalışırken sorguları yavaşlatabilir.')
  if (engine === 'mssql')
    return [
      { label: L('İstatistikleri güncelle'), warning: busy, run: simple(() => 'EXEC sp_updatestats') },
      { label: L('Bütünlük denetimi (CHECKDB)'), warning: busy, run: simple((d) => `DBCC CHECKDB (${d}) WITH NO_INFOMSGS`) },
      {
        label: L('Index\'leri yeniden oluştur'),
        warning: L('Index yenilenirken tablolar kilitlenir. {0}', busy),
        run: simple(
          () =>
            `DECLARE @sql nvarchar(max) = (SELECT STRING_AGG(CAST(N'ALTER INDEX ALL ON ' + QUOTENAME(SCHEMA_NAME(schema_id)) + N'.' + QUOTENAME(name) + N' REBUILD;' AS nvarchar(max)), N' ') FROM sys.tables WHERE is_ms_shipped = 0); EXEC sp_executesql @sql`
        ),
      },
      {
        label: L('Dosyaları küçült (SHRINK)'),
        warning: L('Küçültme index parçalanmasını artırır ve performansı düşürür; yalnızca disk yeri gerçekten gerekiyorsa kullanın.'),
        run: simple((d) => `DBCC SHRINKDATABASE (${d})`),
      },
    ]
  if (engine === 'postgres')
    return [
      { label: 'VACUUM', warning: busy, run: simple(() => 'VACUUM') },
      { label: 'ANALYZE', warning: busy, run: simple(() => 'ANALYZE') },
      { label: 'REINDEX', warning: L('Index yenilenirken tablolar kilitlenir. {0}', busy), run: simple((d) => `REINDEX DATABASE ${d}`) },
    ]
  if (engine === 'mysql')
    return [
      { label: L('Tabloları analiz et'), warning: busy, run: mysqlTables('ANALYZE') },
      { label: L('Tabloları denetle'), warning: busy, run: mysqlTables('CHECK') },
      { label: L('Tabloları iyileştir'), warning: L('İyileştirme tabloları kilitler. {0}', busy), run: mysqlTables('OPTIMIZE') },
    ]
  if (engine === 'sqlite')
    return [
      { label: 'VACUUM', warning: L('Dosya yeniden yazılır.'), run: simple(() => 'VACUUM') },
      { label: 'ANALYZE', warning: busy, run: simple(() => 'ANALYZE') },
      {
        label: L('Bütünlük denetimi'),
        warning: busy,
        run: async (conn, database) => {
          const rows = await dbQuery(conn.id, database, 'PRAGMA integrity_check')
          if (String(rows[0]?.[0]) !== 'ok') throw new Error(rows.map((r) => String(r[0])).join('\n'))
        },
      },
    ]
  return []
}
