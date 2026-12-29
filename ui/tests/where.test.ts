import { test } from 'node:test'
import assert from 'node:assert/strict'
import { parseWhere } from '../src/lib/whereParse'

const columns = [
  { name: 'Id', dataType: 'int' },
  { name: 'Ad', dataType: 'nvarchar' },
  { name: 'Kayıt Tarihi', dataType: 'date' },
]
const short = (text: string, engine: 'mssql' | 'mysql' | 'postgres' = 'mssql') =>
  parseWhere(text, columns, engine)?.map((r) => `${r.logic} ${r.column} ${r.op} ${r.value}${r.value2 ? ` ${r.value2}` : ''}`) ?? null

test('üretilen koşullar kurallara geri döner', () => {
  assert.deepEqual(short('[Id] IN (46171)'), ['AND Id in 46171'])
  assert.deepEqual(short("[Id] >= 5 AND [Ad] LIKE N'%al%' OR [Kayıt Tarihi] BETWEEN '2024-01-01' AND '2024-02-01'"), [
    'AND Id >= 5',
    'AND Ad contains al',
    'OR Kayıt Tarihi between 2024-01-01 2024-02-01',
  ])
  assert.deepEqual(short("Ad <> '' and Ad is not null and id not in (1, 2)"), ['AND Ad is_not_empty ', 'AND Ad is_not_null ', 'AND Id not_in 1, 2'])
  assert.deepEqual(short("`Ad` = \"O'Neil\"", 'mysql'), ["AND Ad = O'Neil"])
  assert.deepEqual(short('"Ad" ILIKE \'a%\'', 'postgres'), ['AND Ad starts_with a'])
  assert.deepEqual(short("Ad IN ('a,b', 'c')"), ["AND Ad in 'a,b', c"])
  assert.deepEqual(short('   '), [])
})

test('kurallara sığmayan koşul çevrilmez', () => {
  for (const text of ['(Id = 1 OR Id = 2) AND Ad = 1', 'len(Ad) > 3', 'Id =', 'Yok = 1', 'Ad = Id', "Ad LIKE 'x'", "Ad LIKE 'a", 'Id IN (SELECT 1)', 'Id = 1 AND', 'Id = 1 ORDER BY Id'])
    assert.equal(short(text), null, text)
})
