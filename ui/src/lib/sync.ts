// Yapı ve veri eşitleme: hedefi kaynağa benzetecek SQL'i üretir, çalıştırmaz.
import { CellValue, ConnectionProfile, DbObjectInfo } from '../types/db'
import { dbQuery } from './dbQuery'
import { alterSql, describeTable, fullType, toDesign } from './tableDesign'
import { TableRef } from './tableOps'
import { createTableSql, indexSql, listObjects, literal, selectExpr, Column, Table } from './transfer'
import { quoteIdent } from './utils'
import { objectDiff, ObjectSide } from './syncObjects'
import { L, locale } from '../i18n'

export interface SyncSide {
  conn: ConnectionProfile
  database: string
  schema: string
}

export interface SyncResult {
  statements: string[]
  notes: string[]
}

export const DATA_LIMIT = 50_000

const ref = (s: SyncSide, name: string): TableRef => ({ conn: s.conn, database: s.database, schema: s.schema, name })

async function tables(s: SyncSide): Promise<DbObjectInfo[]> {
  const all = await listObjects({ connectionId: s.conn.id, database: s.database, engine: s.conn.engine })
  return all.filter((o) => o.kind === 'table' && o.schema === s.schema)
}

const key = (name: string) => name.toLowerCase()

const objectSide = (s: SyncSide): ObjectSide => ({
  engine: s.conn.engine,
  schema: s.schema,
  query: (sql) => dbQuery(s.conn.id, s.database, sql),
  objects: () => listObjects({ connectionId: s.conn.id, database: s.database, engine: s.conn.engine }),
})

export async function structureDiff(source: SyncSide, target: SyncSide, dropExtras: boolean, onProgress: (m: string) => void, withObjects = false): Promise<SyncResult> {
  const e = source.conn.engine
  if (target.conn.engine !== e) throw new Error(L('Yapı eşitleme aynı tür veritabanları arasında yapılır.'))
  const statements: string[] = []
  const later: string[] = []
  const notes: string[] = []
  const newTables: string[] = []
  const src = await tables(source)
  const dst = new Map((await tables(target)).map((t) => [key(t.name), t]))
  const full = (name: string) => `${quoteIdent(target.schema, e)}.${quoteIdent(name, e)}`
  const list = (cols: string[]) => cols.map((c) => quoteIdent(c, e)).join(', ')

  const foreignKey = (table: string, f: Table['foreignKeys'][number]) => {
    const refSchema = f.refSchema === source.schema ? target.schema : f.refSchema
    return `ALTER TABLE ${full(table)} ADD CONSTRAINT ${quoteIdent(f.name, e)} FOREIGN KEY (${list(f.columns)}) REFERENCES ${quoteIdent(refSchema, e)}.${quoteIdent(f.refTable, e)} (${list(f.refColumns)})`
  }

  for (const [i, t] of src.entries()) {
    onProgress(`${i + 1} / ${src.length}: ${t.name}`)
    const a = await describeTable(ref(source, t.name))
    const found = dst.get(key(t.name))
    dst.delete(key(t.name))
    if (!found) {
      newTables.push(t.name)
      if (e === 'sqlite') {
        const rows = await dbQuery(source.conn.id, source.database, `SELECT sql FROM sqlite_master WHERE tbl_name = '${t.name.replace(/'/g, "''")}' AND sql IS NOT NULL ORDER BY type <> 'table'`)
        statements.push(...rows.map((r) => String(r[0])))
        continue
      }
      statements.push(createTableSql(a, e, e, target.schema, t.name))
      for (const k of a.keys.filter((k) => k.kind === 'index' || k.definition === 'index')) {
        const sql = indexSql(k, e, e, target.schema, t.name)
        if (sql) statements.push(sql)
      }
      later.push(...a.foreignKeys.map((f) => foreignKey(t.name, f)))
      continue
    }

    const b = await describeTable(ref(target, found.name))
    const design = toDesign(b, e)
    let changed = false
    const have = new Map(design.map((c) => [key(c.name), c]))
    for (const wanted of toDesign(a, e)) {
      const current = have.get(key(wanted.name))
      have.delete(key(wanted.name))
      if (!current) {
        design.push({ ...wanted, original: null })
        changed = true
      } else if (!current.locked && (current.type.toLowerCase() !== wanted.type.toLowerCase() || current.nullable !== wanted.nullable)) {
        Object.assign(current, { type: wanted.type, nullable: wanted.nullable })
        changed = true
      }
    }
    if (dropExtras) {
      for (const extra of have.values()) {
        design.splice(design.indexOf(extra), 1)
        changed = true
      }
    } else if (have.size) notes.push(L('{0}: hedefte fazladan sütun var ({1})', t.name, [...have.values()].map((c) => c.name).join(', ')))

    if (changed) {
      try {
        statements.push(...(await alterSql(ref(target, found.name), b, design)))
      } catch (error) {
        notes.push(`${t.name}: ${(error as Error).message}`)
      }
    }
    if (e !== 'sqlite') {
      const indexes = new Set(b.keys.map((k) => key(k.name)))
      for (const k of a.keys.filter((k) => (k.kind === 'index' || k.definition === 'index') && !indexes.has(key(k.name)))) {
        const sql = indexSql(k, e, e, target.schema, found.name)
        if (sql) statements.push(sql)
      }
      const fks = new Set(b.foreignKeys.map((f) => key(f.name)))
      later.push(...a.foreignKeys.filter((f) => !fks.has(key(f.name))).map((f) => foreignKey(found.name, f)))
    }
  }

  for (const extra of dst.values()) {
    if (dropExtras) statements.push(`DROP TABLE ${full(extra.name)}`)
    else notes.push(L('Yalnızca hedefte: {0}', extra.name))
  }
  if (!withObjects) return { statements: [...statements, ...later], notes }
  onProgress(L('View, fonksiyon ve trigger’lar karşılaştırılıyor…'))
  const objects = await objectDiff(objectSide(source), objectSide(target), dropExtras, newTables)
  return { statements: [...objects.drops, ...statements, ...later, ...objects.creates], notes: [...notes, ...objects.notes] }
}

const columnsOf = (t: Table) => t.columns.filter((c: Column) => c.computed === null && !/^(rowversion|timestamp)$/i.test(fullType(c, 'mssql')))

export async function dataDiff(source: SyncSide, target: SyncSide, table: string, deleteExtras: boolean): Promise<SyncResult> {
  const e = source.conn.engine
  if (target.conn.engine !== e) throw new Error(L('Veri eşitleme aynı tür veritabanları arasında yapılır.'))
  const a = await describeTable(ref(source, table))
  const b = await describeTable(ref(target, table))
  const primary = a.keys.find((k) => k.kind === 'primary')?.columns ?? []
  if (!primary.length) throw new Error(L('{0}: birincil anahtar yok, satırlar eşleştirilemez.', table))
  const inTarget = new Set(b.columns.map((c) => key(c.name)))
  const columns = columnsOf(a).filter((c) => inTarget.has(key(c.name)))
  const at = primary.map((p) => columns.findIndex((c) => key(c.name) === key(p.name)))
  if (at.some((i) => i < 0)) throw new Error(L('{0}: birincil anahtar iki tarafta da olmalı.', table))

  const full = (s: SyncSide) => `${quoteIdent(s.schema, e)}.${quoteIdent(table, e)}`
  const read = async (s: SyncSide) => {
    const select = columns.map((c, i) => `${selectExpr(c, e)} AS c${i}`).join(', ')
    const sql = e === 'mssql' ? `SELECT TOP (${DATA_LIMIT + 1}) ${select} FROM ${full(s)}` : `SELECT ${select} FROM ${full(s)} LIMIT ${DATA_LIMIT + 1}`
    const rows = await dbQuery(s.conn.id, s.database, sql, DATA_LIMIT + 1)
    if (rows.length > DATA_LIMIT) throw new Error(L('{0}: {1} satırdan büyük tablolar karşılaştırılmaz.', table, DATA_LIMIT.toLocaleString(locale)))
    return new Map(rows.map((r) => [JSON.stringify(at.map((i) => r[i])), r]))
  }

  const from = await read(source)
  const to = await read(target)
  const value = (v: CellValue, i: number) => literal(v, columns[i], e, columns[i], e)
  const where = (row: CellValue[]) => at.map((i) => `${quoteIdent(columns[i].name, e)} = ${value(row[i], i)}`).join(' AND ')
  const deletes: string[] = []
  const updates: string[] = []
  const inserts: string[] = []
  const identity = columns.some((c) => c.identity)

  for (const [k, row] of from) {
    const old = to.get(k)
    to.delete(k)
    if (!old) {
      const overriding = e === 'postgres' && columns.some((c) => c.identity === 'always') ? ' OVERRIDING SYSTEM VALUE' : ''
      const insert = `INSERT INTO ${full(target)} (${columns.map((c) => quoteIdent(c.name, e)).join(', ')})${overriding} VALUES (${row.map(value).join(', ')})`
      inserts.push(e === 'mssql' && identity ? `SET IDENTITY_INSERT ${full(target)} ON; ${insert}; SET IDENTITY_INSERT ${full(target)} OFF` : insert)
      continue
    }
    const changed = columns.map((_, i) => i).filter((i) => !at.includes(i) && JSON.stringify(row[i]) !== JSON.stringify(old[i]))
    if (changed.length) {
      updates.push(`UPDATE ${full(target)} SET ${changed.map((i) => `${quoteIdent(columns[i].name, e)} = ${value(row[i], i)}`).join(', ')} WHERE ${where(row)}`)
    }
  }
  if (deleteExtras) for (const row of to.values()) deletes.push(`DELETE FROM ${full(target)} WHERE ${where(row)}`)

  // PostgreSQL sayacı elle verilen numaralarla ilerlemez; ilerletilmezse sonraki ekleme çakışır
  if (e === 'postgres' && inserts.length) {
    for (const c of columns.filter((c) => /^(smallint|integer|bigint|int[248]?)$/i.test(c.type))) {
      const column = quoteIdent(c.name, e)
      inserts.push(`SELECT setval(pg_get_serial_sequence('${full(target).replace(/'/g, "''")}', '${c.name.replace(/'/g, "''")}'), max(${column})) FROM ${full(target)} HAVING max(${column}) IS NOT NULL`)
    }
  }
  const extra = !deleteExtras && to.size ? [L('Yalnızca hedefte {0} satır var (silinmeyecek).', to.size)] : []
  return {
    statements: [...deletes, ...updates, ...inserts],
    notes: [L('{0} eklenecek, {1} güncellenecek, {2} silinecek.', inserts.length, updates.length, deletes.length), ...extra],
  }
}
