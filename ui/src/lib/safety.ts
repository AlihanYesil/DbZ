// Sorgu çalıştırma güvenliği: WHERE'siz UPDATE / DELETE ve açık işlem takibi.
import { DbEngine } from '../types/db'
import { mask } from './params.ts'

const DEFINITION = /^\s*(CREATE|ALTER)\b[\s\S]*?\b(FUNCTION|PROCEDURE|PROC|TRIGGER|PACKAGE)\b/i

/** Parantez içleri boşaltılır: alt sorgudaki WHERE dıştaki komutu korumaz. */
function topLevel(sql: string): string {
  let depth = 0
  let out = ''
  for (const ch of sql) {
    if (ch === ')') depth = Math.max(0, depth - 1)
    out += depth > 0 && ch !== '\n' ? ' ' : ch
    if (ch === '(') depth++
  }
  return out
}

// bu sözcüklerden sonra gelen update / delete ayrı bir komut değildir (ON DELETE, FOR UPDATE, DO UPDATE…)
const NOT_A_COMMAND = /(\b(on|for|do|then|after|before|or|of|key|grant|revoke|and)|,)\s*$/i

function hasUnguarded(statement: string): boolean {
  const text = topLevel(mask(statement))
  if (DEFINITION.test(text)) return false
  const verbs = [...text.matchAll(/\b(update|delete)\b/gi)].filter((m) => {
    const before = text.slice(0, m.index)
    if (!before.trim()) return true
    if (/^\s*with\b/i.test(before) && /\)\s*$/.test(before)) return true
    // SQL Server'da ';' olmadan alt alta yazılan komutlar
    return /(^|\n)[ \t]*$/.test(before) && !NOT_A_COMMAND.test(before)
  })
  return verbs.some((m) => {
    const rest = text.slice(m.index! + m[0].length)
    const next = rest.search(/\n[ \t]*(select|insert|delete|merge|declare|exec|commit|rollback)\b/i)
    return !/\bwhere\b/i.test(next < 0 ? rest : rest.slice(0, next))
  })
}

export function unguardedStatements(statements: string[], engine: DbEngine): string[] {
  if (engine === 'mongodb' || engine === 'redis') return []
  return statements.filter(hasUnguarded)
}

/** Komut çalıştıktan sonra sekmenin bağlantısında açık işlem var mı. */
export function transactionAfter(open: boolean, sql: string, engine: DbEngine, ok: boolean): boolean {
  if (engine === 'mongodb' || engine === 'redis') return false
  const text = mask(sql)
  if (DEFINITION.test(text)) return open
  const at = String.raw`(?:^|[;\n])[ \t]*`
  const begins = [
    String.raw`begin(?=\s*(?:;|$))`,
    String.raw`begin\s+(?:transaction|tran|work|deferred|immediate|exclusive|isolation|read)\b`,
    String.raw`start\s+transaction\b`,
    String.raw`set\s+(?:session\s+)?autocommit\s*=\s*(?:0|off)\b`,
    String.raw`set\s+implicit_transactions\s+on\b`,
    ...(engine === 'oracle' ? [String.raw`set\s+transaction\b`] : []),
  ]
  const ends = [
    String.raw`commit\b`,
    String.raw`rollback\b(?!\s+(?:work\s+|transaction\s+)?to\b)`,
    String.raw`set\s+(?:session\s+)?autocommit\s*=\s*(?:1|on)\b`,
    ...(engine === 'postgres' || engine === 'sqlite' ? [String.raw`end(?:\s+transaction)?(?=\s*(?:;|$))`] : []),
  ]
  const events = [
    ...[...text.matchAll(new RegExp(`${at}(?:${begins.join('|')})`, 'gi'))].map((m) => ({ at: m.index!, open: true })),
    ...[...text.matchAll(new RegExp(`${at}(?:${ends.join('|')})`, 'gi'))].map((m) => ({ at: m.index!, open: false })),
  ].sort((a, b) => a.at - b.at)
  let state = open
  // başarısız komut işlem açmaz; COMMIT / ROLLBACK denemesi ise hata verse de göstergeyi kapatır
  for (const e of events) if (!e.open || ok) state = e.open
  return state
}
