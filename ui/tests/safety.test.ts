import { test } from 'node:test'
import assert from 'node:assert/strict'
import { transactionAfter, unguardedStatements } from '../src/lib/safety.ts'

const risky = (sql: string) => unguardedStatements([sql], 'mssql').length > 0

test('WHERE koşulu olmayan UPDATE / DELETE yakalanır', () => {
  for (const sql of [
    'delete from t',
    'DELETE t',
    'update t set a = 1',
    'update t set a = (select b from u where u.id = 1)',
    '-- where\nupdate t set a = 1',
    "update t set a = 'where'",
    'with x as (select 1) delete from t',
    'declare @a int\ndelete from t',
    'delete from t\nselect * from t where a = 1',
  ]) assert.equal(risky(sql), true, sql)
})

test('koşullu ya da başka türden komutlar sorulmaz', () => {
  for (const sql of [
    'delete from t where id = 1',
    'update t set a = 1\nwhere id = 2',
    'update t\nset a = 1\nwhere id = 2',
    'select * from t for update',
    'create table c (p int references t on delete cascade)',
    'alter table c add foreign key (p) references t\n  on update cascade',
    'insert into t values (1) on conflict (id) do update set a = 2',
    'insert into t values (1)\non duplicate key update a = 2',
    'create trigger tr on t after insert, update as begin select 1 end',
    'grant select, update on t to u',
    'truncate table t',
    "select 'delete from t'",
  ]) assert.equal(risky(sql), false, sql)
  assert.deepEqual(unguardedStatements(['delete from t'], 'mongodb'), [])
})

test('açık işlem takibi', () => {
  const run = (statements: string[], engine: 'postgres' | 'mssql' | 'mysql' = 'postgres') =>
    statements.reduce((open, sql) => transactionAfter(open, sql, engine, true), false)
  assert.equal(run(['begin']), true)
  assert.equal(run(['BEGIN;', 'delete from t', 'rollback']), false)
  assert.equal(run(['begin transaction', 'commit'], 'mssql'), false)
  assert.equal(run(['start transaction'], 'mysql'), true)
  assert.equal(run(['begin', 'savepoint a', 'rollback to savepoint a']), true)
  assert.equal(run(['begin tran\ndelete from t\ncommit'], 'mssql'), false)
  assert.equal(run(['begin\n  select 1\nend'], 'mssql'), false)
  assert.equal(run(['create procedure p as begin transaction delete from t'], 'mssql'), false)
  assert.equal(run(['select case when 1=1 then 2\nend']), false)
  assert.equal(transactionAfter(false, 'begin', 'postgres', false), false)
})
