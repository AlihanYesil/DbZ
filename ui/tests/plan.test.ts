import { test } from 'node:test'
import assert from 'node:assert/strict'
import { planRequest } from '../src/lib/plan.ts'
import { routineCall } from '../src/lib/utils.ts'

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

test('ağaçtan açılan çağrı sorgusu imzayı ada katmaz', () => {
  assert.equal(routineCall('postgres', 'public', 'topla(n integer)', 'function'), 'SELECT "public"."topla"(/* n integer */);')
  assert.equal(routineCall('postgres', 'public', 'temizle()', 'procedure'), 'CALL "public"."temizle"();')
  assert.equal(routineCall('mssql', 'dbo', 'p', 'procedure'), 'EXEC [dbo].[p];')
  assert.equal(routineCall('mysql', 'db', 'f', 'function'), 'SELECT `f`();')
  assert.equal(routineCall('oracle', 'OKUL', 'P', 'procedure'), 'BEGIN\n  "OKUL"."P"();\nEND;')
})
