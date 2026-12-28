import { test } from 'node:test'
import assert from 'node:assert/strict'
import { decodeText, detectDelimiter, parseDelimited } from '../src/lib/delimited.ts'
import { addForeignKeySql, createIndexSql, dropForeignKeySql, dropIndexSql } from '../src/lib/keyOps.ts'

test('CSV: tırnak, ayraç ve satır sonu korunur', () => {
  const text = '\uFEFFad;not;no\r\n"Şık; Çağrı";"iki\nsatır ""x""";007\r\n;;\r\nson;;1'
  assert.equal(detectDelimiter(text.slice(1)), ';')
  assert.deepEqual(parseDelimited(text, ';'), [['ad', 'not', 'no'], ['Şık; Çağrı', 'iki\nsatır "x"', '007'], ['', '', ''], ['son', '', '1']])
  assert.equal(detectDelimiter('a\tb\tc,d\n'), '\t')
  assert.equal(detectDelimiter('tek\n'), ',')
  assert.throws(() => parseDelimited('a,"b', ','))
})

test('CSV: UTF-8 değilse windows-1254 okunur', () => {
  assert.equal(decodeText(new Uint8Array([0xde, 0xfd, 0xf0]).buffer), 'Şığ')
  assert.equal(decodeText(new TextEncoder().encode('Şığ').buffer as ArrayBuffer), 'Şığ')
})

test('indeks / yabancı anahtar SQL', () => {
  const t = { engine: 'mssql' as const, schema: 'dbo', table: 'o' }
  assert.equal(createIndexSql(t, 'IX', ['a', 'b'], true), 'CREATE UNIQUE INDEX [IX] ON [dbo].[o] ([a], [b]);')
  assert.equal(createIndexSql({ ...t, engine: 'sqlite', schema: 'main' }, 'IX', ['a'], false), 'CREATE INDEX "main"."IX" ON "o" ("a");')
  assert.equal(dropIndexSql(t, 'IX', false), 'DROP INDEX [IX] ON [dbo].[o];')
  assert.equal(dropIndexSql({ ...t, engine: 'postgres' }, 'IX', false), 'DROP INDEX "dbo"."IX";')
  assert.equal(dropIndexSql(t, 'UQ', true), 'ALTER TABLE [dbo].[o] DROP CONSTRAINT [UQ];')
  const fk = { name: 'FK', columns: ['s'], refSchema: 'dbo', refTable: 's', refColumns: ['id'], onDelete: 'CASCADE', onUpdate: 'NO ACTION' }
  assert.equal(addForeignKeySql(t, fk), 'ALTER TABLE [dbo].[o] ADD CONSTRAINT [FK] FOREIGN KEY ([s]) REFERENCES [dbo].[s] ([id]) ON DELETE CASCADE;')
  assert.equal(dropForeignKeySql({ ...t, engine: 'mysql' }, 'FK'), 'ALTER TABLE `dbo`.`o` DROP FOREIGN KEY `FK`;')
  assert.throws(() => addForeignKeySql({ ...t, engine: 'sqlite' }, fk))
})
