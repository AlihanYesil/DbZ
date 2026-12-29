export interface FindOptions {
  matchCase: boolean
  wholeCell: boolean
}

// i / İ / ı / I aynı sayılır; uzunluk değişmediği için konumlar korunur
export const fold = (s: string) => s.replace(/[İIı]/g, 'i').toLowerCase()

export function matches(text: string, find: string, o: FindOptions): boolean {
  if (!find) return false
  const a = o.matchCase ? text : fold(text)
  const b = o.matchCase ? find : fold(find)
  return o.wholeCell ? a === b : a.includes(b)
}

export function replaceText(text: string, find: string, by: string, o: FindOptions): string {
  if (!matches(text, find, o)) return text
  if (o.wholeCell) return by
  const a = o.matchCase ? text : fold(text)
  const b = o.matchCase ? find : fold(find)
  let out = ''
  let from = 0
  for (let at = a.indexOf(b); at >= 0; at = a.indexOf(b, from)) {
    out += text.slice(from, at) + by
    from = at + b.length
  }
  return out + text.slice(from)
}
