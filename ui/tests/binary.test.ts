import assert from 'node:assert/strict'
import { test } from 'node:test'
import { growsInPlace } from '../src/lib/columnDependencies'
import { buildBatch, convert } from '../src/lib/importData'

const options = { dateOrder: 'DMY', decimalSymbol: ',', emptyAsNull: true } as const

test('ikili veri 0x metninden sunucunun yazımına çevrilir', () => {
  assert.equal(convert('0x00FF10ab', 'varbinary(MAX)', options), '0x00FF10ab')
  assert.equal(convert('0x', 'bytea', options), '0x')
  assert.throws(() => convert('0x0', 'blob', options))
  assert.throws(() => convert("0x00'; DROP TABLE t--", 'varbinary(10)', options))
  const sql = (engine: 'mssql' | 'postgres' | 'mysql') =>
    buildBatch('append', { engine, schema: 's', table: 't', columns: [{ name: 'f', dataType: 'blob', key: false, identity: false }] }, [{ row: 1, values: ['0xAB'] }], {})
  assert.match(sql('mssql'), /VALUES \(0xAB\)/)
  assert.match(sql('postgres'), /VALUES \('\\xAB'\)/)
  assert.match(sql('mysql'), /VALUES \(X'AB'\)/)
})

test('yalnızca değişken uzunluk büyümesi yerinde yapılır', () => {
  assert.ok(growsInPlace('nvarchar(50)', 'nvarchar(80)'))
  for (const [a, b] of [['nvarchar(50)', 'nvarchar(max)'], ['nvarchar(50)', 'nvarchar(20)'], ['decimal(18,6)', 'decimal(20,6)'], ['varchar(10)', 'nvarchar(20)'], ['int', 'bigint']])
    assert.ok(!growsInPlace(a, b), `${a} -> ${b}`)
})
