// SQL Server, bir şeyin bağlı olduğu sütunun tipini değiştirmez: indeks, CHECK ve hesaplanan sütun
// aynı transaction içinde kaldırılıp değişiklikten sonra aynı ayarlarla geri kurulur.
import { quoteIdent, sqlString } from './utils'
import { L } from '../i18n'

export interface ResizedColumn {
  name: string
  /** yalnızca değişken uzunluk büyüyor: SQL Server indeks ve kısıtları yerinde tutar */
  inPlace: boolean
}

export function growsInPlace(oldType: string, newType: string): boolean {
  const parse = (s: string) => /^(varchar|nvarchar|varbinary)\((\d+)\)$/i.exec(s.replace(/\s+/g, ''))
  const a = parse(oldType)
  const b = parse(newType)
  return !!a && !!b && a[1].toLowerCase() === b[1].toLowerCase() && Number(b[2]) >= Number(a[2])
}

type Query = (sql: string) => Promise<unknown[][]>

const id = (s: unknown) => quoteIdent(String(s), 'mssql')
const on = (v: unknown) => (Number(v) ? 'ON' : 'OFF')

export async function columnDependencies(
  run: Query,
  target: string,
  resized: ResizedColumn[],
  droppedColumns: string[],
  keyChanged: boolean
): Promise<{ drop: string[]; create: string[] }> {
  const none = { drop: [], create: [] }
  if (!resized.length) return none
  const object = `OBJECT_ID(${sqlString(target, 'mssql', true)})`

  const columnIds = new Map((await run(`SELECT name, column_id FROM sys.columns WHERE object_id = ${object}`)).map((r) => [String(r[0]), Number(r[1])]))
  const changed = new Set(resized.map((c) => columnIds.get(c.name)))
  const rebuild = new Set(resized.filter((c) => !c.inPlace).map((c) => columnIds.get(c.name)))
  const droppedIds = new Set(droppedColumns.map((c) => columnIds.get(c)))

  // hesaplanan sütun her tip değişikliğini engeller
  const computed = new Map<number, unknown[]>()
  for (const r of await run(
    `SELECT d.referenced_minor_id, c.column_id, c.name, c.definition, c.is_persisted, c.is_nullable
     FROM sys.sql_expression_dependencies d JOIN sys.computed_columns c ON c.object_id = d.referencing_id AND c.column_id = d.referencing_minor_id
     WHERE d.referencing_class = 1 AND d.referencing_id = ${object} AND d.referenced_id = ${object}`
  )) {
    if (changed.has(Number(r[0])) && !droppedIds.has(Number(r[1]))) computed.set(Number(r[1]), r)
  }
  const affected = (column: number) => rebuild.has(column) || computed.has(column)

  const checks = new Map<string, unknown[]>()
  for (const r of await run(
    `SELECT d.referenced_minor_id, c.name, c.definition, c.is_disabled, c.is_not_trusted, c.is_not_for_replication, c.object_id
     FROM sys.sql_expression_dependencies d JOIN sys.check_constraints c ON c.object_id = d.referencing_id
     WHERE d.referencing_class = 1 AND d.referenced_id = ${object} AND c.parent_object_id = ${object}`
  )) {
    if (affected(Number(r[0]))) checks.set(String(r[1]), r)
  }

  const indexColumns = await run(
    `SELECT ic.index_id, c.name, ic.is_descending_key, ic.is_included_column, ic.column_id
     FROM sys.index_columns ic JOIN sys.columns c ON c.object_id = ic.object_id AND c.column_id = ic.column_id
     WHERE ic.object_id = ${object} ORDER BY ic.index_id, ic.key_ordinal, ic.index_column_id`
  )
  // filtreli indeksin WHERE'inde geçen sütunlar index_columns'ta görünmeyebilir
  const filters = await run(
    `SELECT referencing_minor_id, referenced_minor_id FROM sys.sql_expression_dependencies
     WHERE referencing_class = 7 AND referencing_id = ${object} AND referenced_id = ${object}`
  )
  const touched = new Set([
    ...indexColumns.filter((r) => affected(Number(r[4]))).map((r) => Number(r[0])),
    ...filters.filter((r) => changed.has(Number(r[1]))).map((r) => Number(r[0])),
  ])

  const indexes = (
    await run(
      `SELECT i.index_id, i.name, i.type, i.is_unique, i.is_primary_key, i.is_unique_constraint, i.filter_definition, i.fill_factor,
              i.is_padded, i.ignore_dup_key, i.allow_row_locks, i.allow_page_locks, i.is_disabled, ds.name, ds.type, s.no_recompute,
              INDEXPROPERTY(i.object_id, i.name, 'IsOptimizedForSequentialKey'),
              (SELECT MAX(p.data_compression_desc) FROM sys.partitions p WHERE p.object_id = i.object_id AND p.index_id = i.index_id)
       FROM sys.indexes i JOIN sys.data_spaces ds ON ds.data_space_id = i.data_space_id
       LEFT JOIN sys.stats s ON s.object_id = i.object_id AND s.stats_id = i.index_id
       WHERE i.object_id = ${object} AND i.type IN (1, 2)`
    )
  )
    .filter((r) => touched.has(Number(r[0])) && !(keyChanged && Number(r[4])))
    // kümelenmiş indeks en son silinir, ilk kurulur
    .sort((a, b) => Number(a[2]) - Number(b[2]))

  if (indexes.some((r) => String(r[14]).trim() === 'PS')) throw new Error(L('Bölümlenmiş indeks bu sütuna bağlı; tipi elle değiştirin.'))
  if (!computed.size && !checks.size && !indexes.length) return none

  // açıklama ve sütun izinleri yeniden kurmada kaybolur; sessizce silmek yerine dur
  const list = (values: unknown[]) => (values.length ? values.map(Number).join(', ') : '-1')
  const computedIds = list([...computed.keys()])
  const indexIds = list(indexes.map((r) => r[0]))
  const [[extras]] = await run(
    `SELECT (SELECT COUNT(*) FROM sys.extended_properties WHERE
         (class = 1 AND major_id = ${object} AND minor_id IN (${computedIds}))
         OR (class = 7 AND major_id = ${object} AND minor_id IN (${indexIds}))
         OR (class = 1 AND major_id IN (${list([...checks.values()].map((r) => r[6]))}))
         OR (class = 1 AND major_id IN (SELECT object_id FROM sys.key_constraints WHERE parent_object_id = ${object} AND unique_index_id IN (${indexIds}))))
       + (SELECT COUNT(*) FROM sys.database_permissions WHERE class = 1 AND major_id = ${object} AND minor_id IN (${computedIds}))`
  )
  if (Number(extras)) throw new Error(L('Bu sütuna bağlı nesnelerde açıklama ya da izin tanımı var; kaybolmasın diye tipi elle değiştirin.'))

  const drop: string[] = []
  const create: string[] = []

  for (const [, , name, definition, persisted, nullable] of computed.values()) {
    create.push(`ALTER TABLE ${target} ADD ${id(name)} AS ${definition}${Number(persisted) ? ` PERSISTED${Number(nullable) ? '' : ' NOT NULL'}` : ''}`)
  }

  for (const r of indexes) {
    const [indexId, name, type, unique, primary, uniqueConstraint, filter, fill, padded, ignoreDup, rowLocks, pageLocks, disabled, space, , noRecompute, sequential, compression] = r
    const own = indexColumns.filter((c) => Number(c[0]) === Number(indexId))
    const keys = own.filter((c) => !Number(c[3])).map((c) => `${id(c[1])}${Number(c[2]) ? ' DESC' : ''}`).join(', ')
    const included = own.filter((c) => Number(c[3])).map((c) => id(c[1])).join(', ')
    const options = [
      `PAD_INDEX = ${on(padded)}`,
      `IGNORE_DUP_KEY = ${on(ignoreDup)}`,
      `STATISTICS_NORECOMPUTE = ${on(noRecompute)}`,
      `ALLOW_ROW_LOCKS = ${on(rowLocks)}`,
      `ALLOW_PAGE_LOCKS = ${on(pageLocks)}`,
      ...(Number(fill) ? [`FILLFACTOR = ${Number(fill)}`] : []),
      ...(Number(sequential) ? ['OPTIMIZE_FOR_SEQUENTIAL_KEY = ON'] : []),
      ...(compression && compression !== 'NONE' ? [`DATA_COMPRESSION = ${compression}`] : []),
    ].join(', ')
    const clustered = Number(type) === 1 ? 'CLUSTERED' : 'NONCLUSTERED'
    const tail = ` WITH (${options}) ON ${id(space)}`
    if (Number(primary) || Number(uniqueConstraint)) {
      drop.push(`ALTER TABLE ${target} DROP CONSTRAINT ${id(name)}`)
      create.push(`ALTER TABLE ${target} ADD CONSTRAINT ${id(name)} ${Number(primary) ? 'PRIMARY KEY' : 'UNIQUE'} ${clustered} (${keys})${tail}`)
    } else {
      drop.push(`DROP INDEX ${id(name)} ON ${target}`)
      create.push(
        `CREATE ${Number(unique) ? 'UNIQUE ' : ''}${clustered} INDEX ${id(name)} ON ${target} (${keys})${included ? ` INCLUDE (${included})` : ''}${filter ? ` WHERE ${filter}` : ''}${tail}`
      )
    }
    if (Number(disabled)) create.push(`ALTER INDEX ${id(name)} ON ${target} DISABLE`)
  }

  for (const [, name, definition, disabled, untrusted, noReplication] of checks.values()) {
    drop.push(`ALTER TABLE ${target} DROP CONSTRAINT ${id(name)}`)
    create.push(
      `ALTER TABLE ${target} WITH ${Number(untrusted) ? 'NOCHECK' : 'CHECK'} ADD CONSTRAINT ${id(name)} CHECK ${Number(noReplication) ? 'NOT FOR REPLICATION ' : ''}${definition}`
    )
    if (Number(disabled)) create.push(`ALTER TABLE ${target} NOCHECK CONSTRAINT ${id(name)}`)
  }

  // hesaplanan sütun, ona bağlı indeks ve kısıtlar gittikten sonra silinir
  for (const r of computed.values()) drop.push(`ALTER TABLE ${target} DROP COLUMN ${id(r[2])}`)
  return { drop, create }
}
