import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readdirSync, readFileSync } from 'node:fs'
import { en } from '../src/i18n/en'

// Koddaki her L('…') metninin İngilizcesi olmalı ve {n} yerleri aynı kalmalı
test('her arayüz metninin İngilizcesi var', () => {
  const files = readdirSync('src', { recursive: true, encoding: 'utf8' }).filter((f) => /\.tsx?$/.test(f) && !f.startsWith('i18n'))
  const missing = new Set<string>()
  for (const file of files) {
    for (const [, raw] of readFileSync(`src/${file}`, 'utf8').matchAll(/\bL\('((?:\\.|[^'\\\n])*)'/g)) {
      const key = raw.replace(/\\(.)/g, (_, c) => (c === 'n' ? '\n' : c === 'r' ? '\r' : c))
      if (!(key in en)) missing.add(`${file}: ${key}`)
    }
  }
  assert.deepEqual([...missing], [])
})

test('çevirilerde yer tutucular korunur', () => {
  const holes = (s: string) => [...new Set(s.match(/\{\d+\}/g) ?? [])].sort().join()
  assert.deepEqual(Object.entries(en).filter(([tr, english]) => holes(tr) !== holes(english)).map(([tr]) => tr), [])
})
