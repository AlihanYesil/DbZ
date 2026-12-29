// JSON ve XML kayıtlarını içe aktarma sayfasına çevirir. İlk satır alan adlarıdır.
import type { Sheet, SheetCell } from './sheetRows'
import { L } from '../i18n'

const cell = (v: unknown): SheetCell =>
  v === null || v === undefined ? null : typeof v === 'object' ? JSON.stringify(v) : (v as string | number | boolean)

function toSheet(name: string, records: Record<string, unknown>[]): Sheet {
  const fields = [...new Set(records.flatMap((r) => Object.keys(r)))]
  if (fields.length === 0) return { name, rows: [] }
  return { name, rows: [fields, ...records.map((r) => fields.map((f) => cell(r[f])))] }
}

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v)

/** Nesne dizisi, ya da içinde böyle bir dizi taşıyan tek nesne: {"data": [...]} */
export function readJson(text: string, name: string): Sheet {
  let data: unknown = JSON.parse(text.replace(/^\uFEFF/, ''))
  if (isObject(data)) data = Object.values(data).find(Array.isArray) ?? [data]
  if (!Array.isArray(data) || !data.every(isObject)) throw new Error(L('JSON dosyası nesnelerden oluşan bir dizi olmalı.'))
  return toSheet(name, data)
}

/** Kök öğenin her alt öğesi bir kayıttır; alanlar alt öğeler ve özniteliklerdir. */
export function readXml(text: string, name: string): Sheet {
  const doc = new DOMParser().parseFromString(text, 'application/xml')
  if (doc.getElementsByTagName('parsererror').length) throw new Error(L('XML dosyası okunamadı.'))
  const records = Array.from(doc.documentElement.children).map((item) => {
    const record: Record<string, unknown> = {}
    for (const a of Array.from(item.attributes)) record[a.name] = a.value
    for (const child of Array.from(item.children)) {
      const nil = child.getAttribute('xsi:nil') === 'true'
      record[child.tagName] = nil ? null : child.textContent
    }
    return record
  })
  return toSheet(name, records)
}
