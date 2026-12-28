// Okunan Excel sayfasından satır aralığı seçme. SheetJS'e bağlı değildir (ana pakete onu çekmesin).

/** Excel'den okunan hücre. Tarih biçimli hücreler metinden ayırt edilsin diye { date } olarak gelir. */
export type SheetCell = string | number | boolean | null | { date: string }

export interface Sheet {
  name: string
  rows: SheetCell[][] // rows[0] = Excel'in 1. satırı
}

export interface RowRange {
  fieldRow: number // 0: alan adı satırı yok
  firstRow: number
  lastRow: number // 0: sona kadar
}

export interface SourceRow {
  row: number // Excel satır numarası
  values: (string | number | boolean | null)[]
}

/** Seçilen satır aralığını alan adları ve veri satırlarına ayırır; tamamen boş satırlar atlanır. */
export function sliceSheet(rows: SheetCell[][], range: RowRange) {
  const width = rows.reduce((w, r) => Math.max(w, r.length), 0)
  const head = range.fieldRow > 0 ? rows[range.fieldRow - 1] ?? [] : []
  const seen = new Set<string>()
  const fields = Array.from({ length: width }, (_, i) => {
    const cell = head[i]
    const base = String((cell && typeof cell === 'object' ? cell.date : cell) ?? '').trim() || `F${i + 1}`
    let name = base
    for (let n = 2; seen.has(name.toLowerCase()); n++) name = `${base}_${n}`
    seen.add(name.toLowerCase())
    return name
  })

  const cells: { row: number; cells: SheetCell[] }[] = []
  const last = range.lastRow > 0 ? Math.min(range.lastRow, rows.length) : rows.length
  for (let row = Math.max(1, range.firstRow); row <= last; row++) {
    const line = rows[row - 1]
    if (line.every((v) => v === null || (typeof v === 'string' && v.trim() === ''))) continue
    cells.push({ row, cells: fields.map((_, i) => line[i] ?? null) })
  }
  const data: SourceRow[] = cells.map((l) => ({
    row: l.row,
    values: l.cells.map((v) => (v && typeof v === 'object' ? v.date : v)),
  }))
  return { fields, rows: data, cells }
}
