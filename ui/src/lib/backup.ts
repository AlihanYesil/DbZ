// SQL Server yedek alma / geri yükleme. Dosya yolları sunucu makinesine aittir.
import { QueryResult } from '../types/db'
import { dbQuery } from './dbQuery'
import { rpc } from './rpc'
import { quoteIdent, sqlString } from './utils'
import { L } from '../i18n'

const lit = (s: string) => sqlString(s, 'mssql', true)
const ident = (s: string) => quoteIdent(s, 'mssql')

export async function userDatabases(connectionId: string): Promise<string[]> {
  const rows = await dbQuery(connectionId, 'master', 'SELECT name FROM sys.databases WHERE database_id > 4 AND state = 0 ORDER BY name')
  return rows.map((r) => String(r[0]))
}

/** Sunucunun varsayılan yedek ve veri klasörleri (bilinmiyorsa boş). */
export async function serverFolders(connectionId: string): Promise<{ backup: string; data: string; log: string }> {
  const rows = await dbQuery(
    connectionId,
    'master',
    `SELECT CAST(SERVERPROPERTY('InstanceDefaultBackupPath') AS nvarchar(512)),
       CAST(SERVERPROPERTY('InstanceDefaultDataPath') AS nvarchar(512)),
       CAST(SERVERPROPERTY('InstanceDefaultLogPath') AS nvarchar(512))`
  )
  const [backup, data, log] = rows[0].map((v) => (v === null ? '' : String(v)))
  return { backup, data, log }
}

export function joinServerPath(folder: string, file: string): string {
  if (!folder) return file
  const separator = folder.includes('/') && !folder.includes('\\') ? '/' : '\\'
  return folder.endsWith(separator) ? folder + file : folder + separator + file
}

export async function backupDatabase(connectionId: string, database: string, path: string): Promise<void> {
  // COPY_ONLY: sunucudaki düzenli yedek zinciri bozulmaz. Var olan dosyanın üstüne yazılmaz, sonuna eklenir.
  await dbQuery(connectionId, 'master', `BACKUP DATABASE ${ident(database)} TO DISK = ${lit(path)} WITH COPY_ONLY, CHECKSUM`)
}

/** Yedek dosyasını verilen ada geri yükler; `replace` var olan veritabanının üstüne yazar. */
export async function restoreDatabase(connectionId: string, path: string, database: string, replace: boolean): Promise<void> {
  const read = async (sql: string) => {
    const res = await rpc<QueryResult>('query.execute', { connectionId, database: 'master', sql, maxRows: 1000, noHistory: true })
    if (!res.ok) throw new Error(res.error || L('Yedek okunamadı'))
    const names = res.columns.map((c) => c.name)
    return res.rows.map((row) => Object.fromEntries(names.map((n, i) => [n, row[i]])))
  }

  // dosyada birden çok yedek varsa en sonuncusu
  const headers = await read(`RESTORE HEADERONLY FROM DISK = ${lit(path)}`)
  const position = Math.max(...headers.map((h) => Number(h.Position)))
  const files = await read(`RESTORE FILELISTONLY FROM DISK = ${lit(path)} WITH FILE = ${position}`)
  const folders = await serverFolders(connectionId)

  // hedef veritabanı varsa kendi dosyaları kullanılır, yoksa adına göre yeni dosyalar açılır
  const existing = await dbQuery(
    connectionId,
    'master',
    `SELECT name, physical_name, type_desc FROM sys.master_files WHERE database_id = DB_ID(${lit(database)})`
  )
  const exists = existing.length > 0
  if (exists && !replace) throw new Error(L('"{0}" adında bir veritabanı zaten var', database))

  const moves = files.map((file, i) => {
    const logical = String(file.LogicalName)
    const isLog = file.Type === 'L'
    const current = existing.find((e) => String(e[0]) === logical)
    const suffix = i === 0 ? '.mdf' : isLog ? `_${i}.ldf` : `_${i}.ndf`
    const target = current ? String(current[1]) : joinServerPath(isLog ? folders.log : folders.data, `${database.replace(/[\\/:*?"<>|]/g, '_')}${suffix}`)
    return `MOVE ${lit(logical)} TO ${lit(target)}`
  })

  const restore = `RESTORE DATABASE ${ident(database)} FROM DISK = ${lit(path)} WITH FILE = ${position}, ${moves.join(', ')}${exists ? ', REPLACE' : ''}, RECOVERY`
  if (!exists) {
    await dbQuery(connectionId, 'master', restore)
    return
  }
  // açık bağlantılar geri yüklemeyi engellemesin
  await dbQuery(connectionId, 'master', `ALTER DATABASE ${ident(database)} SET SINGLE_USER WITH ROLLBACK IMMEDIATE`)
  try {
    await dbQuery(connectionId, 'master', restore)
  } finally {
    await dbQuery(connectionId, 'master', `ALTER DATABASE ${ident(database)} SET MULTI_USER`).catch(() => {})
  }
}
