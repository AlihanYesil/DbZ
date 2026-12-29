// Elle yazılan WHERE koşulunu görsel filtre kurallarına çevirir.
// Kurallarla ifade edilemeyen her şey (parantezli gruplar, fonksiyonlar, alt sorgu…) için null döner.
import type { FilterColumnMeta, FilterOperator, FilterRule } from '../components/FilterSortPanel'
import type { DbEngine } from '../types/db'
import { formatFilterList } from './sqlList.ts'

type Token = { kind: 'string' | 'ident' | 'number' | 'word' | 'symbol'; text: string }

const TOKEN = /\s*(?:(N?'(?:[^']|'')*')|(\[(?:[^\]]|\]\])*\]|`(?:[^`]|``)*`|"(?:[^"]|"")*")|(-?\d+(?:\.\d+)?(?![\w.]))|([\p{L}_@#][\p{L}\p{N}_@#$]*)|(<>|!=|<=|>=|=|<|>|\(|\)|,|;))/uy

function tokenize(text: string, engine: DbEngine): Token[] | null {
  const tokens: Token[] = []
  const source = text.trim()
  const string = (body: string): Token => ({ kind: 'string', text: engine === 'mysql' ? body.replace(/\\\\/g, '\\') : body })
  TOKEN.lastIndex = 0
  while (TOKEN.lastIndex < source.length) {
    const m = TOKEN.exec(source)
    if (!m) return null
    if (m[1]) tokens.push(string(m[1].slice(m[1].indexOf("'") + 1, -1).replace(/''/g, "'")))
    else if (m[2]) {
      const close = m[2].slice(-1)
      const body = m[2].slice(1, -1).split(close + close).join(close)
      // MySQL'de çift tırnak metindir, diğerlerinde sütun adı
      tokens.push(engine === 'mysql' && close === '"' ? string(body) : { kind: 'ident', text: body })
    } else if (m[3]) tokens.push({ kind: 'number', text: m[3] })
    else if (m[4]) tokens.push({ kind: 'word', text: m[4] })
    else tokens.push({ kind: 'symbol', text: m[5] })
  }
  return tokens
}

export function parseWhere(text: string, columns: FilterColumnMeta[], engine: DbEngine): Omit<FilterRule, 'id'>[] | null {
  if (engine === 'mongodb') return null
  const tokens = tokenize(text, engine)
  if (!tokens) return null
  if (tokens.at(-1)?.text === ';') tokens.pop()

  let i = 0
  const word = (w: string) => {
    if (tokens[i]?.kind !== 'word' || tokens[i].text.toUpperCase() !== w) return false
    i++
    return true
  }
  const symbol = (s: string) => {
    if (tokens[i]?.kind !== 'symbol' || tokens[i].text !== s) return false
    i++
    return true
  }
  const literal = (): string | null => {
    const t = tokens[i]
    if (!t) return null
    if (t.kind === 'string' || t.kind === 'number' || (t.kind === 'word' && /^(true|false)$/i.test(t.text))) {
      i++
      return t.text
    }
    return null
  }

  const rules: Omit<FilterRule, 'id'>[] = []
  if (tokens.length === 0) return rules
  word('WHERE')
  let logic: 'AND' | 'OR' = 'AND'

  for (;;) {
    const name = tokens[i]
    if (!name || (name.kind !== 'ident' && name.kind !== 'word')) return null
    const column =
      columns.find((c) => c.name === name.text) ?? columns.find((c) => c.name.toLowerCase() === name.text.toLowerCase())
    if (!column) return null
    i++

    let op: FilterOperator
    let value = ''
    let value2 = ''
    const symbolOp = tokens[i]?.kind === 'symbol' ? tokens[i].text : ''

    if (['=', '!=', '<>', '<', '<=', '>', '>='].includes(symbolOp)) {
      i++
      const v = literal()
      if (v === null) return null
      op = symbolOp === '<>' ? '!=' : (symbolOp as FilterOperator)
      value = v
      if (v === '') {
        if (op !== '=' && op !== '!=') return null
        op = op === '=' ? 'is_empty' : 'is_not_empty'
      }
    } else if (word('IS')) {
      const not = word('NOT')
      if (!word('NULL')) return null
      op = not ? 'is_not_null' : 'is_null'
    } else {
      const not = word('NOT')
      if (word('LIKE') || word('ILIKE')) {
        const pattern = literal()
        if (pattern === null) return null
        const starts = pattern.startsWith('%')
        const ends = pattern.endsWith('%')
        value = pattern.slice(starts ? 1 : 0, ends ? -1 : undefined)
        if (!value || (!starts && !ends) || (not && !(starts && ends))) return null
        op = not ? 'not_contains' : starts && ends ? 'contains' : ends ? 'starts_with' : 'ends_with'
      } else if (word('IN')) {
        if (!symbol('(')) return null
        const items: { text: string; quoted: boolean }[] = []
        do {
          const quoted = tokens[i]?.kind === 'string'
          const v = literal()
          if (v === null) return null
          items.push({ text: v, quoted })
        } while (symbol(','))
        if (!symbol(')')) return null
        op = not ? 'not_in' : 'in'
        value = formatFilterList(items)
      } else if (!not && word('BETWEEN')) {
        const from = literal()
        if (from === null || !word('AND')) return null
        const to = literal()
        if (to === null) return null
        op = 'between'
        value = from
        value2 = to
      } else return null
    }

    rules.push({ enabled: true, logic, column: column.name, op, value, value2 })
    if (i >= tokens.length) return rules
    if (word('AND')) logic = 'AND'
    else if (word('OR')) logic = 'OR'
    else return null
  }
}
