import { test } from 'node:test'
import assert from 'node:assert/strict'
import * as XLSX from 'xlsx'
import { buildXlsx, readXlsx, sliceSheet } from '../src/lib/excel.ts'
import { buildBatch, convert, inferType, type Target } from '../src/lib/importData.ts'

const col = (name: string, dataType: string, extra = {}) => ({ name, dataType, isNumeric: false, isDate: false, ...extra }) as any
const opts = { dateOrder: 'DMY' as const, decimalSymbol: ',' as const, emptyAsNull: true }

test('export: başlıklı / başlıksız, sayı ve tarih hücreleri, sıfır boş', () => {
  const cols = [col('Id', 'int', { isNumeric: true }), col('Tutar', 'decimal', { isNumeric: true }), col('Tarih', 'datetime'), col('Kod', 'nvarchar')]
  const rows = [[1, '3.50', '2024-02-29 13:14:15.997', '007'], [2, 0, null, '=1+1']]
  const withHeader = XLSX.read(buildXlsx(cols, rows, { headers: true, blankZero: true, sheetName: 'a/b' }), { cellNF: true })
  assert.deepEqual(withHeader.SheetNames, ['a_b'])
  const s = withHeader.Sheets['a_b']
  assert.equal(s.A1.v, 'Id')
  assert.equal(s.B2.t, 'n'); assert.equal(s.B2.v, 3.5); assert.equal(s.B2.z, '0.00')
  assert.equal(s.C2.t, 'n'); assert.ok(XLSX.SSF.is_date(s.C2.z))
  assert.equal(s.D2.v, '007'); assert.equal(s.D3.f, undefined)
  assert.equal(s.B3, undefined)
  const bare = XLSX.read(buildXlsx(cols, rows, { headers: false, blankZero: false, sheetName: 't' }))
  assert.equal(bare.Sheets.t.A1.v, 1); assert.equal(bare.Sheets.t.B2.v, 0)
})

test('export: 15 haneden uzun sayı metin olarak korunur', () => {
  const wb = XLSX.read(buildXlsx([col('n', 'decimal', { isNumeric: true })], [['12345678901234567890.12']], { headers: false, blankZero: false, sheetName: 't' }))
  assert.equal(wb.Sheets.t.A1.v, '12345678901234567890.12')
})

test('okuma: tarih hücresi metne döner, satır aralığı ve boş satırlar', () => {
  const bytes = buildXlsx([col('Ad', 'nvarchar'), col('T', 'datetime'), col('D', 'date')], [['a', '2024-02-29 13:14:15.997', '2024-03-01'], [null, null, null], ['b', null, null]], { headers: true, blankZero: false, sheetName: 't' })
  const [sheet] = readXlsx(bytes)
  const { fields, rows } = sliceSheet(sheet.rows, { fieldRow: 1, firstRow: 2, lastRow: 0 })
  assert.deepEqual(fields, ['Ad', 'T', 'D'])
  assert.deepEqual(rows, [{ row: 2, values: ['a', '2024-02-29 13:14:15.997', '2024-03-01'] }, { row: 4, values: ['b', null, null] }])
  assert.deepEqual(sliceSheet(sheet.rows, { fieldRow: 0, firstRow: 4, lastRow: 4 }).fields, ['F1', 'F2', 'F3'])
})

test('dönüştürme', () => {
  assert.equal(convert('1.234,50', 'decimal(10,2)', opts), '1234.50')
  assert.equal(convert(3.5, 'money', opts), '3.5')
  assert.equal(convert('29.02.2024 13:14', 'datetime', opts), '2024-02-29T13:14:00')
  assert.equal(convert('2024-02-29 13:14:15.9971234', 'datetime', opts), '2024-02-29T13:14:15.997')
  assert.equal(convert('2024-03-01', 'datetime', opts), '2024-03-01T00:00:00')
  assert.equal(convert('03/01/2024', 'date', { ...opts, dateOrder: 'MDY' }), '2024-03-01')
  assert.equal(convert('evet', 'bit', opts), true)
  assert.equal(convert(0, 'boolean', opts), false)
  assert.equal(convert('', 'nvarchar(5)', opts), null)
  assert.equal(convert('', 'nvarchar(5)', { ...opts, emptyAsNull: false }), '')
  assert.equal(convert(12, 'nvarchar(5)', opts), '12')
  assert.throws(() => convert('31.02.2024', 'date', opts), /tarih/)
  assert.throws(() => convert('abc', 'int', opts), /sayı/)
  assert.throws(() => convert('1.5', 'int', { ...opts, decimalSymbol: '.' }), /tam sayı/)
  assert.throws(() => convert('abcdef', 'nvarchar(5)', opts), /karakter/)
})

test('yeni tablo tip tahmini', () => {
  assert.equal(inferType([1, 2, null], 'mssql'), 'int')
  assert.equal(inferType([3000000000], 'mssql'), 'bigint')
  assert.equal(inferType([1.25, 10], 'mssql'), 'decimal(18,2)')
  assert.equal(inferType(['007'], 'mssql'), 'nvarchar(255)')
  assert.equal(inferType(['2024-03-01'], 'mssql'), 'nvarchar(255)')
  assert.equal(inferType([{ date: '2024-03-01' }], 'mssql'), 'date')
  assert.equal(inferType([true], 'postgres'), 'boolean')
})

test('SQL üretimi', () => {
  const t: Target = { engine: 'mssql', schema: 'dbo', table: 'o', columns: [{ name: 'Id', dataType: 'int', key: true, identity: true }, { name: 'Ad', dataType: 'nvarchar(10)', key: false, identity: false }] }
  const rows = [{ row: 2, values: ['1', "O'Neil"] }]
  const upsert = buildBatch('upsert', t, rows, {})
  assert.match(upsert, /UPDATE \[dbo\]\.\[o\] SET \[Ad\] = N'O''Neil' WHERE \[Id\] = 1;/)
  assert.doesNotMatch(upsert, /SET \[Id\] =/)
  assert.match(upsert, /SET IDENTITY_INSERT \[dbo\]\.\[o\] ON/)
  assert.match(upsert, /BEGIN TRAN[\s\S]*COMMIT/)
  assert.match(buildBatch('copy', t, rows, {}), /DELETE FROM \[dbo\]\.\[o\];/)
  assert.doesNotMatch(buildBatch('delete', t, rows, {}), /INSERT/)
  assert.throws(() => buildBatch('update', { ...t, columns: t.columns.map((c) => ({ ...c, key: false })) }, rows, {}), /anahtar/)
})
