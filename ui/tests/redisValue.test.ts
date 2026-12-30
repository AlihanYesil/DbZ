import test from 'node:test'
import assert from 'node:assert/strict'
import { blobText, prettyJson, readableValue } from '../src/lib/redisValue'

const php = (s: string) => {
  const r = readableValue(s)
  assert.equal(r?.format, 'PHP')
  return r!.text
}

test('PHP dizisi okunur, anahtar sırası korunur', () => {
  assert.equal(php('a:2:{s:13:"toplamBasvuru";i:52450;s:16:"toplamAktifBelge";i:33283;}'), '{\n  "toplamBasvuru": 52450,\n  "toplamAktifBelge": 33283\n}')
  assert.equal(php('a:2:{i:10;s:1:"b";i:2;s:1:"a";}'), '{\n  "10": "b",\n  "2": "a"\n}')
  assert.equal(php('a:2:{i:0;b:1;i:1;a:0:{}}'), '[\n  true,\n  []\n]')
})

test('PHP metin uzunluğu bayt olarak sayılır', () => {
  assert.equal(php('a:1:{s:3:"şu";s:8:"İğ"; }";}'), '{\n  "şu": "İğ\\"; }"\n}')
})

test('PHP tekil değerler, nesne ve başvuru', () => {
  assert.equal(php('N;'), 'null')
  assert.equal(php('d:0.1;'), '0.1')
  assert.equal(php('i:9223372036854775807;'), '9223372036854775807')
  assert.equal(php('O:8:"App\\User":3:{s:2:"id";i:1;s:7:"\0*\0name";s:1:"x";s:4:"self";r:1;}'), '{\n  "@class": "App\\\\User",\n  "id": 1,\n  "name": "x",\n  "self": "@ref 1"\n}')
})

test('İkili sayılan PHP nesnesi base64\'ten okunur', () => {
  const source = 'O:1:"A":1:{s:4:"\0*\0ş";i:1;}'.replace('s:4', 's:5')
  assert.equal(blobText({ t: '0x..', b: Buffer.from(source).toString('base64') }), source)
  assert.equal(php(source), '{\n  "@class": "A",\n  "ş": 1\n}')
  assert.equal(blobText({ t: '0xFF', b: '/w==' }), '')
})

test('PHP metni içindeki PHP verisi açılır', () => {
  assert.equal(php('s:22:"a:1:{s:1:"k";s:1:"v";}";'), '{\n  "k": "v"\n}')
})

test('Bozuk ya da düz metin olduğu gibi kalır', () => {
  for (const s of ['', 'merhaba', '42', 'a:1:{s:9:"kısa";i:1;}', 'a:1:{i:0;i:1;} fazla', 'i:abc;', 's:5:"abc";', '{bozuk', 'a:999999999:{'])
    assert.equal(readableValue(s), null, s)
})

test('JSON büyük sayıyı ve sırayı bozmaz', () => {
  assert.equal(prettyJson('{"10":12345678901234567890,"2":[],"a":{"b":[1,"x, {y}"],"c":{}}}'), '{\n  "10": 12345678901234567890,\n  "2": [],\n  "a": {\n    "b": [\n      1,\n      "x, {y}"\n    ],\n    "c": {}\n  }\n}')
  assert.equal(readableValue('[1]')?.format, 'JSON')
})
