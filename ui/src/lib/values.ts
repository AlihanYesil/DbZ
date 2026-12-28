import { CellValue, ColumnInfo, QueryResult } from '../types/db'

// Masaüstü tarafı decimal / money değerlerini sistem diline göre ("3,14") metin olarak gönderir;
// SQL ise nokta bekler. Gelen sonuçlar ve elle girilen sayılar tek biçime çevrilir.
const COMMA_DECIMAL = /^\s*(-?\d*),(\d+)\s*$/

export const normalizeNumber = (v: string) => v.replace(COMMA_DECIMAL, '$1.$2')

export function normalizeResult(res: QueryResult): QueryResult {
  const numeric = (res.columns ?? []).flatMap((c, i) => (c.isNumeric ? [i] : []))
  for (const row of res.rows ?? []) {
    for (const i of numeric) {
      const v = row[i]
      if (typeof v === 'string') row[i] = normalizeNumber(v)
    }
  }
  return res
}

const INTEGER_RANGE: Record<string, [number, number]> = {
  tinyint: [0, 255],
  smallint: [-32768, 32767],
  int: [-2147483648, 2147483647],
  integer: [-2147483648, 2147483647],
}

/** Değer sütuna yazılamayacaksa nedenini döndürür. Yalnızca kesin olan hatalar denetlenir. */
export function valueProblem(col: ColumnInfo, v: CellValue): string | null {
  if (v === null || v === undefined) return null
  const type = col.dataType.toLowerCase()
  const s = String(v)
  const shown = s.length > 30 ? `${s.slice(0, 30)}…` : s

  if (/^(tinyint|smallint|int|integer|bigint|decimal|numeric|money|smallmoney|float|real|double)/.test(type)) {
    if (typeof v === 'boolean') return null
    if (!/^\s*-?(\d+(\.\d*)?|\.\d+)([eE][+-]?\d+)?\s*$/.test(s)) return `'${shown}' sayı değil`
    const range = INTEGER_RANGE[type]
    if (range) {
      const n = Number(s)
      if (!Number.isInteger(n)) return `'${shown}' tam sayı değil`
      if (n < range[0] || n > range[1]) return `'${shown}' ${type} sınırının dışında`
    }
    return null
  }

  const length = /char.*\((\d+)\)/.exec(type)
  if (length && s.trimEnd().length > Number(length[1])) {
    return `metin ${s.length} karakter, sütun en fazla ${length[1]} alıyor`
  }
  return null
}
