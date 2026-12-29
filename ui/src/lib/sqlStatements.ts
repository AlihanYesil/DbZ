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
const PLSQL = /^(?:\s|--[^\n]*\n|\/\*[\s\S]*?\*\/)*(BEGIN|DECLARE|CREATE\s+(OR\s+REPLACE\s+)?((NON)?EDITIONABLE\s+)?(FUNCTION|PROCEDURE|TRIGGER|PACKAGE|TYPE))\b/i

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
    if (engine === 'oracle' && /^\s*$/.test(sql.slice(stmtStart, i)) && PLSQL.test(sql.slice(i))) {
      const end = /\n[ \t]*\/[ \t]*(?=\r?\n|$)/.exec(sql.slice(i))
      const stop = end ? i + end.index : len
      pushStatement(stop)
      i = stmtStart = end ? stop + end[0].length : len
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
