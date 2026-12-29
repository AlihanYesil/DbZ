import { test } from 'node:test'
import assert from 'node:assert/strict'
import { planRequest } from '../src/lib/plan.ts'
import { callSql, dropSql, renameDefinition } from '../src/lib/routines.ts'
import { splitSqlStatements } from '../src/lib/sqlStatements.ts'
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

test('nesne adı değiştirilirken yorum ve string içindekilere dokunulmaz, var olan ezilmez', () => {
  const ref = { engine: 'mssql' as const, kind: 'procedure' as const, schema: 'dbo', name: 'eski' }
  assert.equal(renameDefinition(ref, "-- CREATE PROCEDURE yorum\nCREATE OR ALTER PROC [dbo].[eski] AS SELECT 'CREATE VIEW x'", 'yeni'), "-- CREATE PROCEDURE yorum\nCREATE PROC [dbo].[yeni] AS SELECT 'CREATE VIEW x'")
  const ora = { engine: 'oracle' as const, kind: 'function' as const, schema: 'S', name: 'F' }
  assert.equal(renameDefinition(ora, 'CREATE OR REPLACE FUNCTION "S"."F" RETURN NUMBER AS BEGIN RETURN 1; END f;', 'G'), 'CREATE FUNCTION "S"."G" RETURN NUMBER AS BEGIN RETURN 1; END "G";')
  assert.equal(dropSql({ engine: 'postgres', kind: 'function', schema: 'public', name: 'f(a integer)' }), 'DROP FUNCTION "public"."f"(a integer)')
  assert.equal(dropSql({ engine: 'postgres', kind: 'trigger', schema: 'public', name: 't', table: 'x' }), 'DROP TRIGGER "t" ON "public"."x"')
})

test('parametreli çağrı: varsayılana bırakılan atlanır, metin tırnaklanır', () => {
  const sig = { table: true, params: [{ name: 'a', type: 'integer', mode: 'in' as const, hasDefault: true }, { name: 'b', type: 'text', mode: 'in' as const, hasDefault: false }] }
  assert.equal(callSql({ engine: 'postgres', kind: 'function', schema: 's', name: 'f(a integer, b text)' }, sig, [{ value: '', state: 'default' }, { value: "O'Brien", state: 'value' }]), 'SELECT * FROM "s"."f"("b" => \'O\'\'Brien\');')
})

test('yordam tanımı gövdesindeki noktalı virgülden bölünmez', () => {
  assert.equal(splitSqlStatements('CREATE OR ALTER PROC p AS BEGIN SELECT 1; SELECT 2; END\nGO\nSELECT 3;', 'mssql').length, 2)
  assert.equal(splitSqlStatements('DROP PROCEDURE IF EXISTS p;\nCREATE PROCEDURE p() BEGIN SELECT 1; SELECT 2; END;', 'mysql').length, 2)
  assert.equal(splitSqlStatements('SELECT 1; SELECT 2;', 'mysql').length, 2)
})
