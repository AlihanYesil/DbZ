import { test } from 'node:test'
import assert from 'node:assert/strict'
import { matchScore, rank } from '../src/lib/paletteSearch'

test('palet: tam ad, baş, iç, ayrıntı sırası', () => {
  const items = ['SiparisDetay', 'EskiSiparis', 'Siparis', 'Musteri'].map((label) => ({ label, detail: 'dbo.' + label + ' okul' }))
  assert.deepEqual(rank(items, 'siparis').map((i) => i.label), ['Siparis', 'SiparisDetay', 'EskiSiparis'])
})

test('palet: Türkçe i, şemalı ad ve birden çok kelime', () => {
  assert.equal(matchScore('ışık', 'IŞIK', ''), 0)
  assert.equal(matchScore('dbo.ogr', 'Ogrenci', 'dbo.Ogrenci  okul'), 4)
  assert.equal(matchScore('ogrenci okul', 'Ogrenci', 'dbo.Ogrenci  okul'), 3)
  assert.equal(matchScore('ogrenci test', 'Ogrenci', 'dbo.Ogrenci  okul'), -1)
})
