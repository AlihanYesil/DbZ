// İndeks ve yabancı anahtar ekleme / silme SQL'i.
import { DbEngine } from '../types/db'
import { quoteIdent, sqlString } from './utils'
import { L } from '../i18n'

export interface KeyTable {
  engine: DbEngine
  schema: string
  table: string
}

export interface NewForeignKey {
  name: string
  columns: string[]
  refSchema: string
  refTable: string
  refColumns: string[]
  onDelete: string
  onUpdate: string
}

export const fkActions = (engine: DbEngine) =>
  engine === 'mssql' ? ['NO ACTION', 'CASCADE', 'SET NULL', 'SET DEFAULT'] : ['NO ACTION', 'RESTRICT', 'CASCADE', 'SET NULL']

const q = (name: string, t: KeyTable) => quoteIdent(name, t.engine)
const full = (t: KeyTable, schema = t.schema, table = t.table) => `${q(schema, t)}.${q(table, t)}`
const list = (columns: string[], t: KeyTable) => columns.map((c) => q(c, t)).join(', ')

export function createIndexSql(t: KeyTable, name: string, columns: string[], unique: boolean): string {
  const head = `CREATE ${unique ? 'UNIQUE ' : ''}INDEX`
  // SQLite şema adını tabloya değil indekse yazar
  if (t.engine === 'sqlite') return `${head} ${full(t, t.schema, name)} ON ${q(t.table, t)} (${list(columns, t)});`
  return `${head} ${q(name, t)} ON ${full(t)} (${list(columns, t)});`
}

/** İndeks bir UNIQUE kısıtına aitse DROP INDEX çalışmaz; bunu soran sorgu (gerekmiyorsa null). */
export function uniqueConstraintQuery(t: KeyTable, name: string): string | null {
  const lit = (s: string) => sqlString(s, t.engine, t.engine === 'mssql')
  if (t.engine === 'mssql')
    return `SELECT 1 FROM sys.indexes WHERE object_id = OBJECT_ID(${lit(full(t))}) AND name = ${lit(name)} AND is_unique_constraint = 1`
  if (t.engine === 'postgres')
    return `SELECT 1 FROM pg_constraint WHERE conrelid = ${lit(full(t))}::regclass AND conname = ${lit(name)}`
  return null
}

export function dropIndexSql(t: KeyTable, name: string, isConstraint: boolean): string {
  if (isConstraint) return `ALTER TABLE ${full(t)} DROP CONSTRAINT ${q(name, t)};`
  if (t.engine === 'mssql' || t.engine === 'mysql') return `DROP INDEX ${q(name, t)} ON ${full(t)};`
  return `DROP INDEX ${full(t, t.schema, name)};`
}

export function addForeignKeySql(t: KeyTable, fk: NewForeignKey): string {
  if (t.engine === 'sqlite') throw new Error(L('SQLite, var olan tabloya yabancı anahtar eklemeyi desteklemez'))
  const actions = [
    fk.onDelete !== 'NO ACTION' ? ` ON DELETE ${fk.onDelete}` : '',
    fk.onUpdate !== 'NO ACTION' ? ` ON UPDATE ${fk.onUpdate}` : '',
  ].join('')
  return `ALTER TABLE ${full(t)} ADD CONSTRAINT ${q(fk.name, t)} FOREIGN KEY (${list(fk.columns, t)}) REFERENCES ${full(t, fk.refSchema, fk.refTable)} (${list(fk.refColumns, t)})${actions};`
}

export function dropForeignKeySql(t: KeyTable, name: string): string {
  if (t.engine === 'sqlite') throw new Error(L('SQLite, var olan tablodan yabancı anahtar silmeyi desteklemez'))
  return `ALTER TABLE ${full(t)} DROP ${t.engine === 'mysql' ? 'FOREIGN KEY' : 'CONSTRAINT'} ${q(name, t)};`
}
