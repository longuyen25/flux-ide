/**
 * Statement splitting and classification for the SQL console.
 *
 * Lives in `shared` because both sides need it: the renderer splits statements
 * for ⌘↵, and the main process classifies incoming `flux-sql` statements to
 * decide whether a Claude-initiated run needs your approval.
 *
 * ⌘↵ should run the one statement your cursor is in, like DataGrip — which means
 * finding statement boundaries without a real parser. Splitting naively on `;`
 * breaks the moment a semicolon appears inside a string, a comment, or a
 * dollar-quoted procedure body, and "it ran half my statement" is a bad failure
 * on a console with no guardrail. So this walks the text tracking which quoting
 * context it's in and only treats `;` as a terminator at the top level.
 */

export interface Statement {
  text: string
  /** Character offsets into the original buffer. */
  start: number
  end: number
}

export function splitStatements(sql: string): Statement[] {
  const out: Statement[] = []
  let start = 0
  let i = 0

  const push = (end: number): void => {
    const text = sql.slice(start, end)
    if (text.trim()) out.push({ text, start, end })
    start = end + 1
  }

  while (i < sql.length) {
    const c = sql[i]
    const next = sql[i + 1]

    // Line comment — runs to end of line.
    if (c === '-' && next === '-') {
      const nl = sql.indexOf('\n', i)
      i = nl === -1 ? sql.length : nl + 1
      continue
    }
    // Block comment. Snowflake doesn't nest these, so the first close wins.
    if (c === '/' && next === '*') {
      const close = sql.indexOf('*/', i + 2)
      i = close === -1 ? sql.length : close + 2
      continue
    }
    // Dollar-quoted body ($$ … $$), used for procedure/function bodies.
    if (c === '$' && next === '$') {
      const close = sql.indexOf('$$', i + 2)
      i = close === -1 ? sql.length : close + 2
      continue
    }
    // Single- or double-quoted literal/identifier. Both double the quote char to
    // escape it, and a backslash escape is tolerated for single quotes.
    if (c === "'" || c === '"') {
      i += 1
      while (i < sql.length) {
        if (sql[i] === '\\' && c === "'") {
          i += 2
          continue
        }
        if (sql[i] === c) {
          if (sql[i + 1] === c) {
            i += 2
            continue
          }
          i += 1
          break
        }
        i += 1
      }
      continue
    }
    if (c === ';') {
      push(i)
      i += 1
      continue
    }
    i += 1
  }
  push(sql.length)
  return out
}

/**
 * The statement containing `offset`. When the cursor sits in the whitespace
 * *after* a statement (the common case — you just typed `;` and hit ⌘↵) there's
 * no containing statement, so fall back to the last one that ended before it.
 */
export function statementAt(sql: string, offset: number): Statement | null {
  const stmts = splitStatements(sql)
  if (!stmts.length) return null
  for (const s of stmts) {
    if (offset >= s.start && offset <= s.end) return s
  }
  const before = stmts.filter((s) => s.end <= offset).pop()
  return before ?? stmts[0]
}

/** Strip comments so a leading `/* x *​/ drop table` still classifies correctly. */
function bare(sql: string): string {
  return sql
    .replace(/\/\*[\s\S]*?\*\//g, ' ')
    .replace(/--[^\n]*/g, ' ')
    .trim()
}

/** Statements that only read. */
const READ_ONLY = /^(select|with|show|desc|describe|explain)\b/i

/** Verbs that write, in any position — see the `with` caveat in isReadOnly. */
const MUTATING = /\b(insert|update|delete|merge|create|drop|truncate|alter|grant|revoke|copy|put|remove|unset|call|execute)\b/i

/**
 * True when a statement cannot change anything, so Claude may run it unattended.
 *
 * Deliberately an ALLOWLIST rather than a blocklist of dangerous verbs. This
 * connection may well point at production, so the failure
 * mode of guessing wrong is unrecoverable — an unrecognised statement must fall
 * to "ask", not to "run". A blocklist inverts that.
 *
 * `with` is read-only in Snowflake (no data-changing CTE bodies), but we still
 * reject a `with` that mentions a mutating verb anywhere. A quoted literal or an
 * unlucky alias can trip that; the cost is one approval prompt, which is the
 * right side to err on.
 */
export function isReadOnly(sql: string): boolean {
  const text = bare(sql)
  if (!READ_ONLY.test(text)) return false
  if (/^with\b/i.test(text) && MUTATING.test(text)) return false
  return true
}

/**
 * True for statements that destroy data outright, as opposed to merely writing.
 * Decides how loudly the approval prompt shouts.
 */
export function isDestructive(sql: string): boolean {
  return /^(drop|delete|truncate)\b/i.test(bare(sql))
}

/** CREATE OR REPLACE silently drops whatever the name currently holds. That is
 *  only a data loss for containers of data — a view/proc/task is recoverable
 *  from source, a table/schema/database is not. */
const REPLACE_DROPS_DATA =
  /^create\s+or\s+replace\s+(?:transient\s+|temporary\s+|temp\s+|local\s+|global\s+)*(?:dynamic\s+|hybrid\s+|iceberg\s+|external\s+)?(?:table|schema|database)\b/i

/**
 * The bridge's gate: only statements that put existing data at risk of
 * DELETION stop for approval. Routine deploy work
 * from Claude — create / insert / grant / call / update — runs unattended;
 * the prompt exists for deletion risk and for nothing else.
 *
 * Deletion risk is a blocklist by necessity (the auto-run set is open-ended),
 * so the boundary cases are pinned in scripts/test-sql-classify.mjs:
 *   - leading drop / delete / truncate / remove
 *   - create-or-replace of a table / schema / database (drops the old one)
 *   - alter … drop (column, partition, …)
 *   - execute-immediate strings and begin…end blocks that mention a deleting
 *     verb anywhere — a literal can false-positive, but one extra prompt is
 *     the right side to err on for inline dynamic SQL.
 */
export function needsApproval(sql: string): boolean {
  const text = bare(sql)
  if (!text) return true // empty/unparseable: ask, don't guess
  if (isReadOnly(text)) return false
  if (/^(drop|delete|truncate|remove)\b/i.test(text)) return true
  if (REPLACE_DROPS_DATA.test(text)) return true
  if (/^alter\b/i.test(text) && /\bdrop\b/i.test(text)) return true
  if (/^(execute|begin|declare)\b/i.test(text) && /\b(drop|delete|truncate)\b/i.test(text)) return true
  return false
}
