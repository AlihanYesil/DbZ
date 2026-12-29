// Kullanıcı ve rol yönetimi; her motorun SQL'i burada.
import { DbEngine } from '../types/db'
import { dbQuery } from './dbQuery'
import { quoteIdent, sqlString } from './utils'
import { L } from '../i18n'

export interface DbUser {
  /** mssql: login adı (ya da yalnızca veritabanı kullanıcısı), pg: rol, mysql: kullanıcı */
  name: string
  /** yalnızca mysql */
  host?: string
  info: string
  /** mssql: sunucu login'i yok, yalnızca bu veritabanında tanımlı */
  dbOnly?: boolean
  /** mssql: bu veritabanındaki kullanıcı adı */
  dbUser?: string | null
}

export interface UserRole {
  id: string
  label: string
  group: string
  member: boolean
}

export interface UserTarget {
  connectionId: string
  database: string
  engine: DbEngine
}

const q = (t: UserTarget, sql: string) => dbQuery(t.connectionId, t.database, sql)
const lit = (t: UserTarget, s: string) => sqlString(s, t.engine, t.engine === 'mssql')
const id = (t: UserTarget, s: string) => quoteIdent(s, t.engine)
const account = (t: UserTarget, u: { name: string; host?: string }) => `${lit(t, u.name)}@${lit(t, u.host || '%')}`
const text = (v: unknown) => (v === null || v === undefined ? '' : String(v))

export const userKey = (u: DbUser) => `${u.name}@${u.host ?? ''}`

export async function listUsers(t: UserTarget): Promise<DbUser[]> {
  if (t.engine === 'mssql') {
    const rows = await q(
      t,
      `SELECT sp.name COLLATE DATABASE_DEFAULT, CASE sp.type WHEN 'S' THEN N'SQL login' WHEN 'U' THEN N'${L('Windows kullanıcısı')}' ELSE N'${L('Windows grubu')}' END,
         CAST(sp.is_disabled AS int), dp.name
       FROM sys.server_principals sp LEFT JOIN sys.database_principals dp ON dp.sid = sp.sid
       WHERE sp.type IN ('S','U','G') AND sp.name NOT LIKE '##%' AND sp.name NOT LIKE 'NT %'
       UNION ALL
       SELECT dp.name COLLATE DATABASE_DEFAULT, N'${L('yalnızca bu veritabanında')}', 0, dp.name FROM sys.database_principals dp
       WHERE dp.type IN ('S','U','G') AND dp.principal_id > 4 AND NOT EXISTS (SELECT 1 FROM sys.server_principals sp WHERE sp.sid = dp.sid)
       ORDER BY 1`
    )
    return rows.map((r) => ({
      name: text(r[0]),
      info: text(r[1]) + (Number(r[2]) ? L(' • devre dışı') : ''),
      dbUser: r[3] === null ? null : text(r[3]),
      dbOnly: text(r[1]) === L('yalnızca bu veritabanında'),
    }))
  }
  if (t.engine === 'postgres') {
    const rows = await q(
      t,
      `SELECT rolname, concat_ws(' • ', CASE WHEN rolcanlogin THEN '${L('giriş yapabilir')}' ELSE '${L('rol')}' END,
         CASE WHEN rolsuper THEN 'superuser' END, CASE WHEN rolcreatedb THEN '${L('veritabanı açabilir')}' END)
       FROM pg_roles WHERE rolname !~ '^pg_' ORDER BY rolname`
    )
    return rows.map((r) => ({ name: text(r[0]), info: text(r[1]) }))
  }
  const rows = await q(t, 'SELECT User, Host FROM mysql.user ORDER BY User, Host')
  return rows.map((r) => ({ name: text(r[0]), host: text(r[1]), info: text(r[1]) }))
}

// MySQL'de rol yerine seçili veritabanı üzerindeki yetki düzeyi verilir
const MYSQL_LEVELS = [
  { id: 'read', label: L('Okuma (SELECT)'), privileges: 'SELECT' },
  { id: 'write', label: L('Veri yazma (INSERT, UPDATE, DELETE)'), privileges: 'INSERT, UPDATE, DELETE' },
  { id: 'schema', label: L('Yapı değiştirme (CREATE, ALTER, DROP, INDEX)'), privileges: 'CREATE, ALTER, DROP, INDEX' },
]

export async function listRoles(t: UserTarget, user: DbUser): Promise<UserRole[]> {
  if (t.engine === 'mssql') {
    const dbRoles = await q(
      t,
      `SELECT r.name, CASE WHEN m.member_principal_id IS NULL THEN 0 ELSE 1 END
       FROM sys.database_principals r
       LEFT JOIN sys.database_role_members m ON m.role_principal_id = r.principal_id
         AND m.member_principal_id = DATABASE_PRINCIPAL_ID(${user.dbUser ? lit(t, user.dbUser) : 'NULL'})
       WHERE r.type = 'R' AND r.name <> 'public' ORDER BY r.is_fixed_role DESC, r.name`
    )
    const roles = dbRoles.map((r) => ({ id: `db:${r[0]}`, label: text(r[0]), group: L('Veritabanı rolleri ({0})', t.database), member: Number(r[1]) === 1 }))
    if (user.dbOnly) return roles
    const server = await q(
      t,
      `SELECT r.name, CASE WHEN IS_SRVROLEMEMBER(r.name, ${lit(t, user.name)}) = 1 THEN 1 ELSE 0 END
       FROM sys.server_principals r WHERE r.type = 'R' AND r.name <> 'public' ORDER BY r.name`
    )
    return [...roles, ...server.map((r) => ({ id: `srv:${r[0]}`, label: text(r[0]), group: L('Sunucu rolleri'), member: Number(r[1]) === 1 }))]
  }
  if (t.engine === 'postgres') {
    const rows = await q(
      t,
      `SELECT r.rolname, CASE WHEN EXISTS (SELECT 1 FROM pg_auth_members m JOIN pg_roles u ON u.oid = m.member
         WHERE m.roleid = r.oid AND u.rolname = ${lit(t, user.name)}) THEN 1 ELSE 0 END
       FROM pg_roles r WHERE r.rolname <> ${lit(t, user.name)} ORDER BY r.rolname ~ '^pg_', r.rolname`
    )
    return rows.map((r) => ({ id: text(r[0]), label: text(r[0]), group: L('Üyelikler'), member: Number(r[1]) === 1 }))
  }
  // veritabanı adı desen olarak yorumlanmasın diye kaçırılmış biçimi de aranır
  const pattern = t.database.replace(/[_%]/g, '\\$&')
  const grantee = lit(t, `'${user.name}'@'${user.host || '%'}'`)
  const rows = await q(
    t,
    `SELECT PRIVILEGE_TYPE FROM information_schema.SCHEMA_PRIVILEGES
     WHERE GRANTEE = ${grantee} AND TABLE_SCHEMA IN (${lit(t, t.database)}, ${lit(t, pattern)})`
  )
  const granted = new Set(rows.map((r) => text(r[0])))
  return MYSQL_LEVELS.map((l) => ({
    id: l.id,
    label: l.label,
    group: L('{0} veritabanındaki yetkiler', t.database),
    member: l.privileges.split(', ').every((p) => granted.has(p)),
  }))
}

/** Rolü verir (on) ya da geri alır. */
export async function setRole(t: UserTarget, user: DbUser, role: string, on: boolean): Promise<void> {
  if (t.engine === 'mssql') {
    const [kind, name] = [role.slice(0, role.indexOf(':')), role.slice(role.indexOf(':') + 1)]
    if (kind === 'srv') {
      await q(t, `ALTER SERVER ROLE ${id(t, name)} ${on ? 'ADD' : 'DROP'} MEMBER ${id(t, user.name)}`)
      return
    }
    let dbUser = user.dbUser
    if (!dbUser) {
      // rol vermek için login'in bu veritabanında kullanıcısı olmalı
      await q(t, `CREATE USER ${id(t, user.name)} FOR LOGIN ${id(t, user.name)}`)
      dbUser = user.name
      user.dbUser = dbUser
    }
    await q(t, `ALTER ROLE ${id(t, name)} ${on ? 'ADD' : 'DROP'} MEMBER ${id(t, dbUser)}`)
    return
  }
  if (t.engine === 'postgres') {
    await q(t, on ? `GRANT ${id(t, role)} TO ${id(t, user.name)}` : `REVOKE ${id(t, role)} FROM ${id(t, user.name)}`)
    return
  }
  const level = MYSQL_LEVELS.find((l) => l.id === role)!
  const scope = `${id(t, t.database.replace(/[_%]/g, '\\$&'))}.*`
  await q(t, on ? `GRANT ${level.privileges} ON ${scope} TO ${account(t, user)}` : `REVOKE ${level.privileges} ON ${scope} FROM ${account(t, user)}`)
}

export async function createUser(t: UserTarget, name: string, password: string, host: string): Promise<void> {
  if (t.engine === 'mssql') {
    await q(t, `CREATE LOGIN ${id(t, name)} WITH PASSWORD = ${lit(t, password)}`)
    // master / tempdb gibi sistem veritabanlarına kullanıcı eklenmez
    if (!['master', 'tempdb', 'model', 'msdb'].includes(t.database.toLowerCase()))
      await q(t, `CREATE USER ${id(t, name)} FOR LOGIN ${id(t, name)}`)
    return
  }
  if (t.engine === 'postgres') {
    await q(t, `CREATE ROLE ${id(t, name)} LOGIN PASSWORD ${lit(t, password)}`)
    return
  }
  await q(t, `CREATE USER ${account(t, { name, host })} IDENTIFIED BY ${lit(t, password)}`)
}

export async function setPassword(t: UserTarget, user: DbUser, password: string): Promise<void> {
  if (t.engine === 'mssql') await q(t, `ALTER LOGIN ${id(t, user.name)} WITH PASSWORD = ${lit(t, password)}`)
  else if (t.engine === 'postgres') await q(t, `ALTER ROLE ${id(t, user.name)} PASSWORD ${lit(t, password)}`)
  else
    try {
      await q(t, `ALTER USER ${account(t, user)} IDENTIFIED BY ${lit(t, password)}`)
    } catch (e) {
      // MySQL 5.6 ve öncesi bu sözdizimini tanımaz
      if (!/syntax/i.test((e as Error).message)) throw e
      await q(t, `SET PASSWORD FOR ${account(t, user)} = PASSWORD(${lit(t, password)})`)
    }
}

export async function dropUser(t: UserTarget, user: DbUser): Promise<void> {
  if (t.engine === 'mssql') {
    if (user.dbUser && user.dbUser !== 'dbo') await q(t, `DROP USER ${id(t, user.dbUser)}`)
    if (!user.dbOnly) await q(t, `DROP LOGIN ${id(t, user.name)}`)
  } else if (t.engine === 'postgres') await q(t, `DROP ROLE ${id(t, user.name)}`)
  else await q(t, `DROP USER ${account(t, user)}`)
}
