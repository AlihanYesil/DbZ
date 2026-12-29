import { test } from 'node:test'
import assert from 'node:assert/strict'
import { arrange, EMPTY_LAYOUT, moveColumn } from '../src/lib/gridLayout.ts'
import { matches, replaceText } from '../src/lib/findReplace.ts'

test('sütun düzeni: gizle, sabitle, taşı', () => {
  const names = ['a', 'b', 'c', 'd']
  assert.deepEqual(arrange(names, EMPTY_LAYOUT), { indices: [0, 1, 2, 3], frozen: 0, hidden: 0 })
  assert.deepEqual(arrange(names, { order: [], hidden: ['b'], frozen: ['c'] }), { indices: [2, 0, 3], frozen: 1, hidden: 1 })
  const moved = moveColumn(names, EMPTY_LAYOUT, 'd', 'b')
  assert.deepEqual(arrange(names, moved).indices, [0, 3, 1, 2])
  assert.deepEqual(arrange(names, moveColumn(names, moved, 'd', 'c')).indices, [0, 1, 2, 3])
  // hepsi gizliyse hepsi gösterilir; yeni sütun sona eklenir
  assert.equal(arrange(['a'], { order: [], hidden: ['a'], frozen: [] }).indices.length, 1)
  assert.deepEqual(arrange([...names, 'e'], moved).indices, [0, 3, 1, 2, 4])
  assert.deepEqual(moveColumn(names, { ...EMPTY_LAYOUT, frozen: ['a'] }, 'c', 'a').frozen, ['a', 'c'])
})

test('bul ve değiştir', () => {
  const any = { matchCase: false, wholeCell: false }
  assert.equal(matches('İZMİR', 'izmir', any), true)
  assert.equal(matches('ID', 'id', any), true)
  assert.equal(matches('abc', 'ABC', { matchCase: true, wholeCell: false }), false)
  assert.equal(replaceText('Ali ali ALİ', 'ali', 'Veli', any), 'Veli Veli Veli')
  assert.equal(replaceText('a.b.c', '.', '$&', any), 'a$&b$&c')
  assert.equal(replaceText('abc', 'ab', 'x', { matchCase: false, wholeCell: true }), 'abc')
})
