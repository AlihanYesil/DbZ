import { CellValue, ColumnInfo, QueryResult, ResultColumn } from '../types/db'
import { L } from '../i18n'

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
    if (!/^\s*-?(\d+(\.\d*)?|\.\d+)([eE][+-]?\d+)?\s*$/.test(s)) return L('\'{0}\' sayı değil', shown)
    const range = INTEGER_RANGE[type]
    if (range) {
      const n = Number(s)
      if (!Number.isInteger(n)) return L('\'{0}\' tam sayı değil', shown)
      if (n < range[0] || n > range[1]) return L('\'{0}\' {1} sınırının dışında', shown, type)
    }
    return null
  }

  const length = /char.*\((\d+)\)/.exec(type)
  if (length && s.trimEnd().length > Number(length[1])) {
    return L('metin {0} karakter, sütun en fazla {1} alıyor', s.length, length[1])
  }
  return null
}

// Hücreye yazılan metni kaydedilecek değere çevirir (tablo ve form görünümü ortak)
export function coerceDraft(col: ResultColumn, draft: string, isNull: boolean): CellValue {
  if (isNull) return null
  // boş bırakılan sayı / tarih / mantıksal alan NULL'dır ('' SQL'de hata veya 1900-01-01 olur)
  if (draft.trim() === '' && (col.isNumeric || col.isDate || col.isBoolean)) return null
  if (col.isNumeric) draft = normalizeNumber(draft)
  if (col.isBoolean) {
    const l = draft.trim().toLowerCase()
    return l === 'true' || l === '1' || l === 't' || l === 'yes'
  }
  if (col.isNumeric && draft.trim() !== '' && !isNaN(Number(draft)) && Math.abs(Number(draft)) < 9007199254740991) {
    return Number(draft)
  }
  return draft
}
