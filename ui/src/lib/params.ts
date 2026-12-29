// Parametreli sorgular: ":ad" yazılan yerler çalıştırmadan önce sorulur.
import { DbEngine } from '../types/db'
import { sqlString } from './utils.ts'

export interface QueryParam {
  value: string
  kind: 'auto' | 'text' | 'null' | 'raw'
}

/** Yorum, string, tırnaklı ad ve $$ gövdeleri aynı uzunlukta boşluğa çevrilir. */
export const mask = (sql: string) =>
  sql.replace(/--[^\n]*|\/\*[\s\S]*?\*\/|'(?:[^']|'')*'|"(?:[^"]|"")*"|`[^`]*`|\[(?:[^\]]|\]\])*\]|(\$[A-Za-z0-9_]*\$)[\s\S]*?\1/g, (m) => m.replace(/[^\n]/g, ' '))

/** Yordam tanımlarında ":new", "label:" gibi yazımlar parametre değildir. */
const DEFINITION = /^\s*(CREATE|ALTER)\b[\s\S]*?\b(FUNCTION|PROCEDURE|PROC|TRIGGER|PACKAGE)\b/i

function places(sql: string, engine: DbEngine) {
  if (engine === 'mongodb' || engine === 'redis') return []
  const masked = mask(sql)
  if (DEFINITION.test(masked)) return []
  return [...masked.matchAll(/(?<![:\w\\]):([A-Za-z_]\w*)(?![\w:])/g)]
    .filter((m) => !(engine === 'oracle' && /^(new|old)$/i.test(m[1])))
    .map((m) => ({ name: m[1], at: m.index!, length: m[0].length }))
}

export const findParams = (statements: string[], engine: DbEngine): string[] => [...new Set(statements.flatMap((s) => places(s, engine).map((p) => p.name)))]

export function paramLiteral(engine: DbEngine, p: QueryParam): string {
  if (p.kind === 'null') return 'NULL'
  if (p.kind === 'raw') return p.value
  // "007" gibi değerler sayıya çevrilirse baştaki sıfır kaybolur
  if (p.kind === 'auto' && /^-?(0|[1-9]\d*)(\.\d+)?$/.test(p.value)) return p.value
  return sqlString(p.value, engine, engine === 'mssql')
}

export function applyParams(sql: string, engine: DbEngine, values: Record<string, QueryParam>): string {
  let out = sql
  for (const p of places(sql, engine).reverse()) {
    if (values[p.name]) out = out.slice(0, p.at) + paramLiteral(engine, values[p.name]) + out.slice(p.at + p.length)
  }
  return out
}
