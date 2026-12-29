// Yabancı anahtar hücresi için başvurulan tablodaki değerler.
import { CellValue, ColumnInfo, ConnectionProfile, QueryResult, TableStructure } from '../types/db'
import { buildWhereFromRules, FilterRule } from '../components/FilterSortPanel'
import { rpc } from './rpc'
import { L } from '../i18n'

export interface LookupItem {
  value: CellValue
  label: string
}

const TEXT = /char|text|string/i

export function createLookup(connection: ConnectionProfile, database: string) {
  const structures = new Map<string, Promise<TableStructure>>()
  return async (column: ColumnInfo, search: string): Promise<LookupItem[]> => {
    const schema = column.foreignSchema ?? ''
    const table = column.foreignTable!
    const key = `${schema}.${table}`
    let structure = structures.get(key)
    if (!structure) {
      structure = rpc<TableStructure>('schema.tableStructure', { connectionId: connection.id, database, schema, table })
      structures.set(key, structure)
      structure.catch(() => structures.delete(key))
    }
    const columns = (await structure).columns
    const target = column.foreignColumn!
    const label = columns.find((c) => c.name !== target && TEXT.test(c.dataType))?.name

    const rules: FilterRule[] = []
    const text = search.trim()
    if (text) {
      const rule = (name: string, op: FilterRule['op']): FilterRule => ({ id: name, enabled: true, logic: 'OR', column: name, op, value: text, value2: '' })
      const targetType = columns.find((c) => c.name === target)?.dataType ?? ''
      if (TEXT.test(targetType)) rules.push(rule(target, 'contains'))
      else if (/^-?\d+$/.test(text)) rules.push(rule(target, '='))
      if (label) rules.push(rule(label, 'contains'))
      if (!rules.length) return []
    }
    const res = await rpc<QueryResult>('table.data', {
      connectionId: connection.id,
      database,
      schema,
      table,
      page: 1,
      pageSize: 200,
      orderBy: target,
      orderDir: 'ASC',
      filter: buildWhereFromRules(rules, columns, connection.engine) || undefined,
      requestId: `fk_${Date.now()}`,
    })
    if (!res.ok) throw new Error(res.error ?? L('Liste alınamadı'))
    const at = (name?: string) => res.columns.findIndex((c) => c.name === name)
    return res.rows.map((row) => ({ value: row[at(target)], label: label ? String(row[at(label)] ?? '') : '' }))
  }
}
