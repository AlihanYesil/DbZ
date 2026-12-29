// Excel (.xlsx / .xls) okuma ve yazma. SheetJS yalnızca bu dosyada kullanılır.
import * as XLSX from 'xlsx'
import { CellValue, ResultColumn } from '../types/db'
import type { Sheet, SheetCell } from './sheetRows'
import { L, locale } from '../i18n'

export type { SheetCell, Sheet, RowRange, SourceRow } from './sheetRows'
export { sliceSheet } from './sheetRows'

export const EXCEL_MAX_ROWS = 1_048_576
const MAX_TEXT = 32767

const DATE_VALUE = /^(\d{4})-(\d\d)-(\d\d)(?:[ T](\d\d):(\d\d)(?::(\d\d)(?:\.(\d+))?)?)?$/
const EPOCH = Date.UTC(1899, 11, 30)

const pad = (n: number, size = 2) => String(n).padStart(size, '0')

function numberCell(v: string | number): XLSX.CellObject | null {
  const s = String(v).trim()
  if (!/^-?(\d+(\.\d*)?|\.\d+)([eE][+-]?\d+)?$/.test(s)) return null
  // Excel 15 anlamlı haneden fazlasını tutamaz; kaybolmasın diye metin bırakılır
  if (s.replace(/[eE].*$/, '').replace(/[-.]/g, '').replace(/^0+/, '').length > 15) return null
  const decimals = /^-?\d*\.(\d+)$/.exec(s)?.[1].length
  return { t: 'n', v: Number(s), ...(decimals ? { z: `0.${'0'.repeat(Math.min(decimals, 30))}` } : {}) }
}

function dateCell(s: string): XLSX.CellObject | null {
  const m = DATE_VALUE.exec(s)
  if (!m || Number(m[1]) < 1901) return null
  const ms = Number((m[7] ?? '').padEnd(3, '0').slice(0, 3))
  const serial = (Date.UTC(+m[1], +m[2] - 1, +m[3], +(m[4] ?? 0), +(m[5] ?? 0), +(m[6] ?? 0), ms) - EPOCH) / 86400000
  const z = m[4] === undefined ? 'yyyy-mm-dd' : ms ? 'yyyy-mm-dd hh:mm:ss.000' : 'yyyy-mm-dd hh:mm:ss'
  return { t: 'n', v: serial, z }
}

function toCell(v: CellValue, col: ResultColumn, blankZero: boolean): XLSX.CellObject | null {
  if (v === null || v === undefined) return null
  if (col.isNumeric && typeof v !== 'boolean') {
    if (blankZero && Number(v) === 0) return null
    const n = numberCell(v)
    if (n) return n
  }
  if (typeof v === 'boolean') return { t: 'b', v }
  if (typeof v === 'number') return { t: 'n', v }
  const type = col.dataType.toLowerCase()
  if (col.isDate || /^(date|datetime|smalldatetime|datetime2|timestamp without)/.test(type)) {
    const d = dateCell(v)
    if (d) return d
  }
  return { t: 's', v: v.length > MAX_TEXT ? v.slice(0, MAX_TEXT) : v }
}

export function buildXlsx(
  columns: ResultColumn[],
  rows: CellValue[][],
  options: { headers: boolean; blankZero: boolean; sheetName: string }
): Uint8Array {
  const offset = options.headers ? 1 : 0
  if (rows.length + offset > EXCEL_MAX_ROWS) {
    throw new Error(L('Excel bir sayfada en fazla {0} satır tutar. Filtreleyip tekrar deneyin.', EXCEL_MAX_ROWS.toLocaleString(locale)))
  }
  const sheet: XLSX.WorkSheet = {}
  if (options.headers) {
    columns.forEach((c, i) => (sheet[XLSX.utils.encode_cell({ r: 0, c: i })] = { t: 's', v: c.name }))
  }
  rows.forEach((row, r) =>
    columns.forEach((col, c) => {
      const cell = toCell(row[c], col, options.blankZero)
      if (cell) sheet[XLSX.utils.encode_cell({ r: r + offset, c })] = cell
    })
  )
  sheet['!ref'] = XLSX.utils.encode_range({
    s: { r: 0, c: 0 },
    e: { r: Math.max(0, rows.length + offset - 1), c: Math.max(0, columns.length - 1) },
  })
  sheet['!cols'] = columns.map((c) => ({ wch: Math.min(40, Math.max(10, c.name.length + 2)) }))

  const name = options.sheetName.replace(/[\\/?*[\]:]/g, '_').slice(0, 31) || 'Sayfa1'
  const book = XLSX.utils.book_new()
  XLSX.utils.book_append_sheet(book, sheet, name)
  return new Uint8Array(XLSX.write(book, { type: 'array', bookType: 'xlsx', compression: true }))
}

function dateText(serial: number, date1904: boolean): string {
  const ms = Math.round((serial + (date1904 ? 1462 : 0)) * 86400000)
  const d = new Date(EPOCH + ms)
  const millis = d.getUTCMilliseconds()
  const time = `${pad(d.getUTCHours())}:${pad(d.getUTCMinutes())}:${pad(d.getUTCSeconds())}${millis ? `.${pad(millis, 3)}` : ''}`
  if (serial >= 0 && serial < 1 && !date1904) return time
  const day = `${d.getUTCFullYear()}-${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())}`
  return time === '00:00:00' ? day : `${day} ${time}`
}

export function readXlsx(data: Uint8Array | ArrayBuffer): Sheet[] {
  const book = XLSX.read(data, { type: 'array', cellNF: true, cellText: false })
  const date1904 = Boolean(book.Workbook?.WBProps?.date1904)
  return book.SheetNames.map((name) => {
    const sheet = book.Sheets[name]
    const rows: SheetCell[][] = []
    if (sheet['!ref']) {
      const range = XLSX.utils.decode_range(sheet['!ref'])
      for (let r = 0; r <= range.e.r; r++) {
        const row: SheetCell[] = []
        for (let c = 0; c <= range.e.c; c++) {
          const cell: XLSX.CellObject | undefined = sheet[XLSX.utils.encode_cell({ r, c })]
          if (!cell || cell.t === 'z' || cell.t === 'e' || cell.v === undefined) row.push(null)
          else if (cell.t === 'n' && cell.z && XLSX.SSF.is_date(String(cell.z))) row.push({ date: dateText(cell.v as number, date1904) })
          else row.push(cell.v as string | number | boolean)
        }
        rows.push(row)
      }
    }
    return { name, rows }
  })
}
