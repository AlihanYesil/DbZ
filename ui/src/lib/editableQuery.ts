// Sorgu sonucunun düzenlenebilmesi için: sorgu tek bir tablodan, sütunları olduğu gibi okumalı.
// Emin olunamayan her durumda null döner; yanlış tabloya ya da sütuna yazmaktansa salt okunur kalır.

export interface Name {
  value: string
  quoted: boolean
}

export interface SelectSource {
  schema: Name | null
  table: Name
}

interface Token extends Name {
  kind: 'word' | 'punct' | 'other'
}

const PATTERN = /\s+|--[^\n]*|\/\*[\s\S]*?\*\/|[Nn]?'(?:[^']|'')*'|"(?:[^"]|"")*"|\[(?:[^\]]|\]\])*\]|`(?:[^`]|``)*`|[\p{L}_#@][\p{L}\p{N}_$#@]*|\d+(?:\.\d+)?|[\s\S]/gu

function tokenize(sql: string): Token[] {
  const tokens: Token[] = []
  for (const [text] of sql.matchAll(PATTERN)) {
    if (/^\s|^--|^\/\*/.test(text)) continue
    const quote = /^["[`]/.test(text) && text.length > 1
    if (quote) {
      const close = text.slice(-1)
      tokens.push({ kind: 'word', quoted: true, value: text.slice(1, -1).split(close + close).join(close) })
    } else if (/^[\p{L}_#@]/u.test(text) && !/^n'/i.test(text)) tokens.push({ kind: 'word', quoted: false, value: text })
    else tokens.push({ kind: text.length === 1 && /[(),.;*]/.test(text) ? 'punct' : 'other', quoted: false, value: text })
  }
  return tokens
}

// Bunlardan biri dış sorguda geçerse satırlar tek bir tablo satırına karşılık gelmeyebilir
const BLOCKING = ['join', 'union', 'intersect', 'except', 'minus', 'group', 'having', 'into', 'apply', 'pivot', 'unpivot', 'for', 'distinct', 'select', 'from']
const CLAUSES = ['where', 'order', 'limit', 'offset', 'fetch', 'option']

export function parseEditableSelect(sql: string): SelectSource | null {
  const tokens = tokenize(sql)
  while (tokens.at(-1)?.value === ';') tokens.pop()
  let i = 0
  const peek = () => tokens[i]
  const word = (value: string) => {
    const t = peek()
    if (t?.kind !== 'word' || t.quoted || t.value.toLowerCase() !== value) return false
    i++
    return true
  }
  const punct = (value: string) => {
    if (peek()?.kind !== 'punct' || peek().value !== value) return false
    i++
    return true
  }
  const name = (): Name | null => {
    const t = peek()
    if (t?.kind !== 'word') return null
    i++
    return { value: t.value, quoted: t.quoted }
  }
  const reserved = () => {
    const t = peek()
    return t?.kind === 'word' && !t.quoted && [...BLOCKING, ...CLAUSES, 'with', 'as', 'inner', 'left', 'right', 'full', 'cross', 'outer', 'natural'].includes(t.value.toLowerCase())
  }

  if (!word('select')) return null
  if (word('top')) {
    const open = punct('(')
    if (peek()?.kind !== 'other') return null
    i++
    if (open && !punct(')')) return null
    if (word('percent') || word('with')) return null
  }

  // sütun listesi: *, takma.*, sütun, takma.sütun. Takma ad ya da ifade kabul edilmez.
  do {
    if (punct('*')) continue
    if (reserved() || !name()) return null
    while (punct('.')) {
      if (punct('*')) break
      if (!name()) return null
    }
  } while (punct(','))
  if (!word('from')) return null

  const parts: Name[] = []
  do {
    if (reserved()) return null
    const part = name()
    if (!part) return null
    parts.push(part)
  } while (punct('.'))
  if (parts.length > 2) return null

  if (word('as')) {
    if (!name()) return null
  } else if (peek()?.kind === 'word' && !reserved()) i++
  if (word('with')) {
    if (!punct('(')) return null
    while (i < tokens.length && !punct(')')) i++
  }

  const next = peek()
  if (next && !(next.kind === 'word' && !next.quoted && CLAUSES.includes(next.value.toLowerCase()))) return null
  let depth = 0
  for (; i < tokens.length; i++) {
    const t = tokens[i]
    if (t.value === '(' && t.kind === 'punct') depth++
    else if (t.value === ')' && t.kind === 'punct') depth--
    else if (depth === 0 && (t.value === ';' || (t.kind === 'word' && !t.quoted && BLOCKING.includes(t.value.toLowerCase())))) return null
  }

  const table = parts[parts.length - 1]
  return { schema: parts.length === 2 ? parts[0] : null, table }
}
