import { test } from 'node:test'
import assert from 'node:assert/strict'
import { parseEditableSelect } from '../src/lib/editableQuery.ts'

const source = (sql: string) => {
  const r = parseEditableSelect(sql)
  return r ? [r.schema?.value ?? '', r.table.value].join('.') : null
}

test('düzenlenebilir: tek tablodan olduğu gibi okuyan sorgular', () => {
  assert.equal(source('select * FROM ogrenci."Ogrenci" as o where o."DurumId"=29003'), 'ogrenci.Ogrenci')
  assert.equal(source('SELECT TOP (100) * FROM [dbo].[t] WITH (NOLOCK) ORDER BY 1 DESC;'), 'dbo.t')
  assert.equal(source('select o.Id, o.Ad from Ogrenci o'), '.Ogrenci')
  assert.equal(source("-- not\nselect * from t where a in (select id from b group by id) and n = 'union join' limit 5"), '.t')
})

test('salt okunur: satır ya da sütun tabloya birebir bağlanamıyorsa', () => {
  for (const sql of [
    'select * from a join b on a.id = b.id',
    'select * from a, b',
    'select Numara as Id from t',
    'select Numara Id from t',
    'select Id = Numara from t',
    'select count(*) from t',
    'select distinct Ad from t',
    'select * from t group by a',
    'select * from t union select * from u',
    'select * from (select * from t) x',
    'select * from db.dbo.t',
    'select * from t; delete from t',
    'select * from t\nselect * from u',
    'select * into y from t',
    'with x as (select 1) select * from x',
    'update t set a = 1',
  ]) {
    assert.equal(source(sql), null, sql)
  }
})
