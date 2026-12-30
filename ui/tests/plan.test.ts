import { test } from 'node:test'
import assert from 'node:assert/strict'
import { planRequest } from '../src/lib/plan.ts'
import { bareCall, callSql, definedRoutine, dropSql, missingParam, renameDefinition } from '../src/lib/routines.ts'
import { splitSqlStatements } from '../src/lib/sqlStatements.ts'
import { routineCall } from '../src/lib/utils.ts'
import { applyParams, findParams } from '../src/lib/params.ts'
import { parsePlan } from '../src/lib/planTree.ts'
import { createStatements, normalize, requalify, sortByUse } from '../src/lib/syncObjects.ts'

test('plan: sorguyu çalıştıracak hiçbir biçim üretilmez', () => {
  assert.deepEqual(planRequest('postgres', 'delete from t;'), { sql: 'EXPLAIN (FORMAT JSON)\ndelete from t' })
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

test('parametreler: string, yorum, ::tür, := ve yordam tanımı parametre sayılmaz', () => {
  const sql = "select :id, ':yok', x::text, y := 1 -- :yok\nfrom t where a = :ad and b = :id"
  assert.deepEqual(findParams([sql], 'postgres'), ['id', 'ad'])
  assert.deepEqual(findParams(['create trigger tr before insert on t for each row begin select :x; end'], 'oracle'), [])
  assert.equal(
    applyParams('select :id, :ad, :bos', 'postgres', { id: { value: '5', kind: 'auto' }, ad: { value: "O'Neil", kind: 'auto' }, bos: { value: '', kind: 'null' } }),
    "select 5, 'O''Neil', NULL"
  )
  assert.equal(applyParams('select :k', 'mysql', { k: { value: '007', kind: 'auto' } }), "select '007'")
})

test('görsel plan: PostgreSQL JSON ve SQLite satırları ağaca dönüşür', () => {
  const json = JSON.stringify([{ Plan: { 'Node Type': 'Sort', 'Total Cost': 10, 'Plan Rows': 3, Plans: [{ 'Node Type': 'Seq Scan', 'Relation Name': 't', 'Total Cost': 6 }] } }])
  const pg = parsePlan('postgres', ['QUERY PLAN'], [[json]])!
  assert.equal(pg.title, 'Sort')
  assert.equal(pg.children[0].scan, true)
  const lite = parsePlan('sqlite', ['id', 'parent', 'notused', 'detail'], [[2, 0, 0, 'SCAN t'], [3, 2, 0, 'SEARCH u USING INDEX i']])!
  assert.equal(lite.title, 'SCAN t')
  assert.equal(lite.children[0].title, 'SEARCH u USING INDEX i')
})

test('nesne eşitleme: şema değişimi, karşılaştırma ve bağımlılık sırası', () => {
  assert.equal(requalify('postgres', "select 'a.x', a.t.id from a.t, ba.t", 'a', 'b'), "select 'a.x', \"b\".t.id from \"b\".t, ba.t")
  const v = (schema: string) => ({ engine: 'mssql' as const, kind: 'view' as const, schema, name: 'v' })
  assert.equal(normalize(v('a'), 'CREATE OR ALTER VIEW v AS\n select * from a.t;'), normalize(v('b'), 'CREATE   VIEW [b].[v] AS select * from [b].t'))
  const item = (kind: 'view' | 'function', name: string, def: string) => ({ ref: { engine: 'postgres' as const, kind, schema: 'a', name }, key: name, defs: [def] })
  const top = item('view', 'ust', 'CREATE OR REPLACE VIEW "a"."ust" AS select * from alt')
  const base = item('view', 'alt', 'CREATE OR REPLACE VIEW "a"."alt" AS select 1')
  assert.deepEqual(sortByUse([top, base]).map((i) => i.ref.name), ['alt', 'ust'])
  assert.deepEqual(createStatements(base, 'a', 'b', false), ['CREATE OR REPLACE VIEW "b"."alt" AS select 1'])
})

test('çalıştır: kaydedilen prosedür / fonksiyon tanınır', () => {
  const at = (engine: Parameters<typeof definedRoutine>[0], sql: string) => {
    const r = definedRoutine(engine, sql, 'vars')
    return r && [r.kind, r.schema, r.name].join('|')
  }
  assert.equal(at('mssql', "--exec [dbo].[x] 0,32\n    CREATE OR ALTER PROCEDURE [dbo].[sp_RPR]\n(\n @a int\n)\nWITH EXECUTE AS 'dbo'\nAS\nBEGIN select 1 END"), 'procedure|dbo|sp_RPR')
  assert.equal(at('mssql', '/* x */ alter proc rapor @a int as select 1'), 'procedure|vars|rapor')
  assert.equal(at('mssql', 'CREATE FUNCTION dbo.[a]]b](@n int) returns int as begin return 1 end'), 'function|dbo|a]b')
  assert.equal(at('mssql', 'CREATE PROCEDURE baska.dbo.p AS select 1'), null)
  assert.equal(at('mssql', 'CREATE TABLE t (a int)'), null)
  assert.equal(at('mssql', 'DROP PROCEDURE dbo.p'), null)
  assert.equal(at('mssql', "select 'CREATE PROCEDURE p'"), null)
  assert.equal(at('postgres', 'CREATE OR REPLACE FUNCTION public.Topla(a int) RETURNS int AS $$ select 1 $$'), 'function|public|topla')
  assert.equal(at('postgres', 'CREATE FUNCTION f() RETURNS trigger AS $$ begin end $$'), null)
  assert.equal(at('postgres', 'ALTER FUNCTION f() OWNER TO x'), null)
  assert.equal(at('mysql', 'CREATE DEFINER=`root`@`localhost` PROCEDURE `rapor`(IN a int) select 1'), 'procedure|vars|rapor')
  assert.equal(at('oracle', 'CREATE OR REPLACE EDITIONABLE PROCEDURE "HR".rapor(a NUMBER) IS BEGIN NULL; END;'), 'procedure|HR|RAPOR')
})

test('çalıştır: parametresiz çağrı ve boş değer', () => {
  assert.equal(bareCall('mssql', 'EXEC [dbo].[sp_RPR];', 'dbo')?.name, 'sp_RPR')
  assert.equal(bareCall('postgres', 'CALL "public"."p"(/* a integer */);', 'public')?.name, 'p')
  assert.equal(bareCall('mssql', 'EXEC dbo.p 1, 2', 'dbo'), null)
  assert.equal(bareCall('mssql', "EXEC ('select 1')", 'dbo'), null)
  const sig = { table: false, params: [{ name: '@a', type: 'nvarchar(50)', mode: 'in' as const, hasDefault: false }, { name: '@b', type: 'int', mode: 'in' as const, hasDefault: false }] }
  const v = (value: string, state: 'value' | 'null' = 'value') => ({ value, state })
  assert.equal(missingParam(sig, [v(''), v('')])?.name, '@b')
  assert.equal(missingParam(sig, [v(''), v('', 'null')]), undefined)
  assert.equal(missingParam(sig, [v(''), v('0')]), undefined)
})
