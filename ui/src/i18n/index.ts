// Arayüz dili. Anahtar Türkçe metnin kendisidir; İngilizce karşılığı en.ts'dedir.
// Dil modüller yüklenmeden belli olmalı, bu yüzden değiştirince sayfa yeniden yüklenir.
import { en } from './en'

export type Lang = 'tr' | 'en'

const KEY = 'dbz_lang'

// Excel işçisinde localStorage yoktur; dil işçinin adıyla verilir
const stored = typeof localStorage !== 'undefined' ? localStorage.getItem(KEY) : (globalThis as { name?: string }).name

export const lang: Lang = stored === 'en' ? 'en' : 'tr'
export const locale = lang === 'en' ? 'en-US' : 'tr-TR'

/** L('{0} satır', 5): {n} yerlerine sırayla verilen değerler yazılır. */
export function L(key: string, ...args: unknown[]): string {
  const text = lang === 'en' ? en[key] ?? key : key
  return args.length ? text.replace(/\{(\d+)\}/g, (hole, i) => (Number(i) < args.length ? String(args[Number(i)]) : hole)) : text
}

// Örnek kodlardaki Türkçe adlar (yeni_view, tablo_adi…) İngilizce arayüzde İngilizce önerilir
const SAMPLES: Record<string, string> = {
  yeni_deger: 'new_value', yeni_trigger_fn: 'new_trigger_fn', yeni_trigger: 'new_trigger', yeni_prosedur: 'new_procedure', yeni_fonksiyon: 'new_function',
  YENI_PROSEDUR: 'NEW_PROCEDURE', YENI_FONKSIYON: 'NEW_FUNCTION', yeni_view: 'new_view', tablo_adi: 'table_name', tablo_a: 'table_a', tablo_b: 'table_b',
  sutun1: 'column1', sutun2: 'column2', sutun: 'column_name', deger1: 'value1', deger2: 'value2', deger: 'val', ozet: 'summary', merhaba: 'hello', 'b.ad': 'b.name',
}
const SAMPLE_NAMES = new RegExp(`\\b(${Object.keys(SAMPLES).map((k) => k.replace('.', '\\.')).join('|')})\\b`, 'g')
export const sample = (text: string) => (lang === 'en' ? text.replace(SAMPLE_NAMES, (name) => SAMPLES[name]) : text)

export function saveLang(next: Lang) {
  localStorage.setItem(KEY, next)
}
