import { sqlString } from './utils'
import { CellValue, DbEngine, ResultColumn } from '../types/db'

export interface ListItem {
  text: string
  quoted: boolean
}

// Excel sütunu, alt alta / virgüllü liste veya "IN ('a','b')" metnini değerlere ayırır.
export function parseList(input: string): ListItem[] {
  let s = input.trim().replace(/^(not\s+)?in\s*(?=\()/i, '')
  if (s.startsWith('(') && s.endsWith(')')) s = s.slice(1, -1)

  const token = /\s*(?:N?'((?:[^']|'')*)'|"((?:[^"]|"")*)"|([^,;\t\r\n]+))\s*/g
  const out: ListItem[] = []
  let m: RegExpExecArray | null
  while ((m = token.exec(s))) {
    if (m[1] !== undefined) out.push({ text: m[1].replace(/''/g, "'"), quoted: true })
    else if (m[2] !== undefined) out.push({ text: m[2].replace(/""/g, '"'), quoted: true })
    else {
      const text = m[3].trim()
      if (text && text.toUpperCase() !== 'NULL') out.push({ text, quoted: false })
    }
  }
  return out
}

// Filtre kutusuna yazılacak "a, b, c" biçimi
export function formatFilterList(items: ListItem[]): string {
  return items
    .map(({ text }) =>
      /[,;'"\t\r\n]|^\s|\s$|^null$|^$/i.test(text) ? `'${text.replace(/'/g, "''")}'` : text
    )
    .join(', ')
}

function quote(text: string, engine: DbEngine, unicode = false): string {
  return sqlString(text, engine, unicode)
}

// Grid değerlerinden IN (...) listesi; NULL'lar IN ile eşleşmediği için atlanır
export function toInList(values: CellValue[], col: ResultColumn, engine: DbEngine): string {
  const unicode = col.dataType.toLowerCase().startsWith('n') && !col.isNumeric
  const literals = values
    .filter((v) => v !== null && v !== undefined)
    .map((v) => {
      if (typeof v === 'boolean') return engine === 'mssql' ? (v ? '1' : '0') : v ? 'TRUE' : 'FALSE'
      if (typeof v === 'number') return String(v)
      const s = String(v)
      if (col.isNumeric && /^-?\d+(\.\d+)?$/.test(s)) return s
      return quote(s, engine, unicode)
    })
  return `(${[...new Set(literals)].join(', ')})`
}

/**
 * SQL metninde "IN (" sonrasına yapıştırılan listeyi literal'lere çevirir.
 * Uygun değilse null döner (normal yapıştırma yapılır).
 */
export function sqlListForPaste(textBefore: string, pasted: string, engine: DbEngine): string | null {
  if (!/\bin\s*\((?:[^()]*,)?\s*$/i.test(textBefore)) return null
  if (/^\s*\(?\s*(select|with)\b/i.test(pasted)) return null
  const items = parseList(pasted)
  if (items.length < 2) return null
  return items
    .map(({ text, quoted }) =>
      !quoted && /^-?(0|[1-9]\d*)(\.\d+)?$/.test(text) ? text : quote(text, engine)
    )
    .join(', ')
}
