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

export function saveLang(next: Lang) {
  localStorage.setItem(KEY, next)
}
