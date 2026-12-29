export interface SqlStatementRange {
  index: number
  text: string
  from: number
  to: number
}

/**
 * Splits a SQL script into individual executable statements delimited by `;`
 * while respecting single-quoted strings, double-quoted identifiers,
 * MSSQL bracket identifiers [...], line comments (--), block comments (/* * /),
 * and PostgreSQL dollar-quoted strings ($tag$...$tag$).
 */
const PLSQL = /^(?:\s|--[^\n]*\n|\/\*[\s\S]*?\*\/)*(BEGIN(?!\s+(?:TRANSACTION|WORK)\b|\s*;)|DECLARE|CREATE\s+(OR\s+REPLACE\s+)?((NON)?EDITIONABLE\s+)?(FUNCTION|PROCEDURE|TRIGGER|PACKAGE|TYPE))\b/i

const COMMENTS = String.raw`^(?:\s|--[^\n]*\n|\/\*[\s\S]*?\*\/)*`
const TSQL = new RegExp(COMMENTS + String.raw`(CREATE(\s+OR\s+ALTER)?|ALTER)\s+(PROC|PROCEDURE|FUNCTION|TRIGGER)\b`, 'i')
const COMPOUND = new RegExp(COMMENTS + String.raw`CREATE\b[^;(]*?\b(PROCEDURE|FUNCTION|TRIGGER)\b[\s\S]*?\bBEGIN\b`, 'i')

/** Gövdesinde ';' olan bir tanım burada başlıyorsa nerede bittiği: [komutun sonu, devam yeri]. */
function blockEnd(sql: string, at: number, engine?: string): [number, number] | null {
  const rest = sql.slice(at)
  const rule =
    engine === 'oracle' && PLSQL.test(rest) ? /\n[ \t]*\/[ \t]*(?=\r?\n|$)/
    : engine === 'mssql' && TSQL.test(rest) ? /\n[ \t]*GO[ \t]*(?=\r?\n|$)/i
    // MySQL ve SQLite'ta ayırıcı yoktur: tanım betiğin sonuna kadar sürer
    : (engine === 'mysql' || engine === 'sqlite') && COMPOUND.test(rest) ? /(?!)/
    : null
  if (!rule) return null
  const end = rule.exec(rest)
  return end ? [at + end.index, at + end.index + end[0].length] : [sql.length, sql.length]
}

export function splitSqlStatements(sql: string, engine?: string): SqlStatementRange[] {
  const statements: SqlStatementRange[] = []
  const len = sql.length
  let i = 0
  let stmtStart = 0

  const pushStatement = (end: number) => {
    const raw = sql.slice(stmtStart, end)
    // Trim leading/trailing whitespace & keep accurate offsets
    const leadMatch = raw.match(/^\s*/)
    const trailMatch = raw.match(/\s*$/)
    const from = stmtStart + (leadMatch ? leadMatch[0].length : 0)
    const to = end - (trailMatch ? trailMatch[0].length : 0)
    const text = sql.slice(from, to)
    // Ignore comment-only chunks
    const stripped = text
      .replace(/--[^\r\n]*/g, '')
      .replace(/\/\*[\s\S]*?\*\//g, '')
      .trim()
    if (stripped.length > 0) {
      statements.push({
        index: statements.length + 1,
        text,
        from,
        to,
      })
    }
  }

  while (i < len) {
    const block = engine && /^\s*$/.test(sql.slice(stmtStart, i)) && /\S/.test(sql[i]) ? blockEnd(sql, i, engine) : null
    if (block) {
      pushStatement(block[0])
      i = stmtStart = block[1]
      continue
    }
    const ch = sql[i]
    const next = sql[i + 1]

    // Line comment --
    if (ch === '-' && next === '-') {
      i += 2
      while (i < len && sql[i] !== '\n') i++
      continue
    }

    // Block comment /* ... */
    if (ch === '/' && next === '*') {
      i += 2
      while (i < len && !(sql[i] === '*' && sql[i + 1] === '/')) i++
      i += 2
      continue
    }

    // Single-quoted string '...'
    if (ch === "'") {
      i++
      while (i < len) {
        if (sql[i] === "'" && sql[i + 1] === "'") {
          i += 2
          continue
        }
        if (sql[i] === "'") {
          i++
          break
        }
        i++
      }
      continue
    }

    // Double-quoted identifier "..."
    if (ch === '"') {
      i++
      while (i < len) {
        if (sql[i] === '"' && sql[i + 1] === '"') {
          i += 2
          continue
        }
        if (sql[i] === '"') {
          i++
          break
        }
        i++
      }
      continue
    }

    // MSSQL bracket identifier [...]
    if (ch === '[') {
      i++
      while (i < len) {
        if (sql[i] === ']' && sql[i + 1] === ']') {
          i += 2
          continue
        }
        if (sql[i] === ']') {
          i++
          break
        }
        i++
      }
      continue
    }

    // PostgreSQL dollar-quoted string $tag$...$tag$
    if (ch === '$') {
      const m = sql.slice(i).match(/^\$[A-Za-z0-9_]*\$/)
      if (m) {
        const tag = m[0]
        const endIdx = sql.indexOf(tag, i + tag.length)
        if (endIdx >= 0) {
          i = endIdx + tag.length
          continue
        }
      }
    }

    // Statement delimiter
    if (ch === ';') {
      pushStatement(i)
      i++
      stmtStart = i
      continue
    }

    i++
  }

  if (stmtStart < len) {
    pushStatement(len)
  }

  return statements
}

export function getStatementAtCursor(
  sql: string,
  cursorOffset: number,
  engine?: string
): SqlStatementRange | null {
  const stmts = splitSqlStatements(sql, engine)
  if (stmts.length === 0) return null

  // Exact hit inside statement range (allowing trailing semicolon position)
  for (const s of stmts) {
    if (cursorOffset >= s.from && cursorOffset <= s.to + 1) {
      return s
    }
  }

  // Fallback: nearest preceding statement (e.g. cursor sits right after ';')
  let best: SqlStatementRange | null = null
  for (const s of stmts) {
    if (s.to <= cursorOffset) best = s
  }
  return best ?? stmts[0]
}
