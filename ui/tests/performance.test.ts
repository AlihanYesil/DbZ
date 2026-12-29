import { test } from 'node:test'
import assert from 'node:assert/strict'
import { explainMonitorError, perSecond, topSql } from '../src/lib/performance'

const at = (at: number, total: number | null) => ({ at, total, running: 0, sessions: 0, blocked: 0 })

test('performans: hız iki ölçümün farkıdır; ilk ölçüm, yeniden başlama ve okunamayan sayaç boş kalır', () => {
  assert.equal(perSecond(at(1000, 100), at(4000, 160)), 20)
  assert.equal(perSecond(undefined, at(4000, 160)), null)
  assert.equal(perSecond(at(1000, 500), at(4000, 3)), null)
  assert.equal(perSecond(at(1000, null), at(4000, 3)), null)
})

test('performans: sorgular yalnızca okur, yetki hatası açıklanır', () => {
  for (const engine of ['mssql', 'mysql', 'postgres'] as const)
    for (const order of ['cpu', 'average', 'count', 'reads'] as const) assert.match(topSql(engine, order, { schema: 'public', version: 160000 }), /^SELECT /)
  assert.match(explainMonitorError('VIEW SERVER STATE permission was denied'), /GRANT VIEW SERVER STATE/)
  assert.equal(explainMonitorError('timeout'), 'timeout')
})
