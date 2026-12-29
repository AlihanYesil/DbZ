import { test } from 'node:test'
import assert from 'node:assert/strict'
import { planRequest } from '../src/lib/plan.ts'

test('plan: sorguyu çalıştıracak hiçbir biçim üretilmez', () => {
  assert.deepEqual(planRequest('postgres', 'delete from t;'), { sql: 'EXPLAIN (FORMAT TEXT)\ndelete from t' })
  for (const engine of ['postgres', 'mysql', 'sqlite'] as const) {
    for (const sql of [
      'select 1; delete from t',
      "select E'\\'' ; delete from t; --'",
      'select 1--1; delete from t',
      'ANALYZE delete from t',
      '/* x */ analyze select 1',
      '# x\nANALYZE delete from t',
      'explain analyze delete from t',
      '',
    ]) {
      assert.ok('error' in planRequest(engine, sql), `${engine}: ${sql}`)
    }
  }
  // SQL Server: koruma sunucudadır (SHOWPLAN), metin değiştirilmez
  assert.deepEqual(planRequest('mssql', ' delete from t; delete from u '), { sql: 'delete from t; delete from u' })
})
