import fs from 'node:fs/promises'
import path from 'node:path'
import os from 'node:os'

const PROJECTS_DIR = path.join(os.homedir(), '.claude', 'projects')

/** Claude Code encodes a project's cwd into its transcript dir name. */
function encodeCwd(cwd: string): string {
  return cwd.replace(/[^a-zA-Z0-9]/g, '-')
}

/**
 * True if `claude --resume <sessionId>` launched from `cwd` would find a
 * conversation. Claude scopes resume to the project dir, so we check the exact
 * `<encode(cwd)>/<sessionId>.jsonl` path — and require size > 0 so a session
 * that was created (`--session-id`) but never used doesn't trigger a resume that
 * errors with "No conversation found".
 */
export async function hasResumableTranscript(cwd: string, sessionId: string): Promise<boolean> {
  // Check ONLY encode(cwd)/<id>.jsonl — `claude --resume <id>` is scoped to the
  // launch dir's project folder, so a transcript under any OTHER dir is NOT
  // resumable from here. A cross-dir match would make us launch a resume Claude
  // can't fulfil ("No conversation found"), dropping the user at a bare shell
  // instead of a session. Require size > 0 so a created-but-unused one doesn't
  // count.
  try {
    const st = await fs.stat(path.join(PROJECTS_DIR, encodeCwd(cwd), `${sessionId}.jsonl`))
    return st.isFile() && st.size > 0
  } catch {
    return false
  }
}

/** Locate a `<sessionId>.jsonl` anywhere under the projects dir. */
async function findById(sessionId: string): Promise<string | null> {
  const name = `${sessionId}.jsonl`
  try {
    const dirs = await fs.readdir(PROJECTS_DIR)
    for (const d of dirs) {
      const p = path.join(PROJECTS_DIR, d, name)
      try {
        await fs.stat(p)
        return p
      } catch {
        /* not in this dir */
      }
    }
  } catch {
    /* projects dir missing */
  }
  return null
}

/** Newest .jsonl transcript for a cwd (or anywhere, if the cwd dir is empty). */
async function newestInCwd(cwd: string): Promise<string | null> {
  const candidates: string[] = []

  const encoded = path.join(PROJECTS_DIR, encodeCwd(cwd))
  try {
    const files = await fs.readdir(encoded)
    for (const f of files) if (f.endsWith('.jsonl')) candidates.push(path.join(encoded, f))
  } catch {
    /* dir doesn't exist — fall through to scan */
  }

  if (candidates.length === 0) {
    // Fallback: scan all project dirs (encoding scheme may differ across versions).
    try {
      const dirs = await fs.readdir(PROJECTS_DIR)
      for (const d of dirs) {
        try {
          const files = await fs.readdir(path.join(PROJECTS_DIR, d))
          for (const f of files)
            if (f.endsWith('.jsonl')) candidates.push(path.join(PROJECTS_DIR, d, f))
        } catch {
          /* skip */
        }
      }
    } catch {
      return null
    }
  }

  // Newest by mtime.
  let newest: { p: string; t: number } | null = null
  for (const p of candidates) {
    try {
      const st = await fs.stat(p)
      if (!newest || st.mtimeMs > newest.t) newest = { p, t: st.mtimeMs }
    } catch {
      /* skip */
    }
  }
  return newest?.p ?? null
}

/**
 * The transcript for a session. With a session id we read that exact file (so
 * sessions sharing a repo don't collide); otherwise the newest .jsonl for cwd.
 */
async function findTranscript(cwd: string, sessionId?: string): Promise<string | null> {
  if (sessionId) {
    const byId = await findById(sessionId)
    if (byId) return byId
    // fall through to newest-by-cwd if the id's file isn't there yet
  }
  return newestInCwd(cwd)
}

// Below this, a resolved transcript is too thin to summarize (e.g. a session
// that just booted, whose own <uuid>.jsonl has no real conversation yet).
const MIN_CONVO_CHARS = 160

function textOf(content: unknown): string {
  if (typeof content === 'string') return content
  if (Array.isArray(content)) {
    return content
      .filter((b): b is { type: string; text: string } => b?.type === 'text' && !!b.text)
      .map((b) => b.text)
      .join(' ')
  }
  return ''
}

/** User + assistant prose from a transcript file, capped. '' if unreadable. */
async function buildConvo(file: string, maxChars: number): Promise<string> {
  let raw: string
  try {
    raw = await fs.readFile(file, 'utf8')
  } catch {
    return ''
  }

  const turns: string[] = []
  for (const line of raw.split('\n')) {
    if (!line.trim()) continue
    try {
      const obj = JSON.parse(line)
      const role = obj?.message?.role ?? obj?.type
      if (role !== 'user' && role !== 'assistant') continue
      const text = textOf(obj?.message?.content).trim()
      // Skip tool-result noise and empty lines.
      if (!text || text.startsWith('[') || text.length < 2) continue
      turns.push(`${role === 'user' ? 'User' : 'Assistant'}: ${text}`)
    } catch {
      /* skip malformed line */
    }
  }

  if (turns.length === 0) return ''

  // Always anchor on the first user request (states the session's intent), then
  // fill the remaining budget with the most recent turns.
  const firstUserIdx = turns.findIndex((t) => t.startsWith('User:'))
  const anchor = firstUserIdx >= 0 ? turns[firstUserIdx] : ''
  const budget = Math.max(0, maxChars - anchor.length - 8)

  let recent = ''
  for (let i = turns.length - 1; i > firstUserIdx; i--) {
    const next = turns[i] + '\n' + recent
    if (next.length > budget) break
    recent = next
  }

  return (anchor ? `${anchor}\n${recent}` : recent).trim()
}

/**
 * Recent conversation prose for the summarizer. Prefers the session's own
 * transcript (per-session id), but if that is too thin to summarize — e.g. a
 * freshly-booted session whose <uuid>.jsonl has barely any conversation, which
 * makes the model degenerate — it falls back to the repo's newest transcript so
 * the tab shows the repo's latest work rather than nothing/garbage. Returns ''
 * when there is genuinely nothing substantial to summarize.
 */
export async function recentConversation(
  cwd: string,
  sessionId?: string,
  maxChars = 4000
): Promise<string> {
  const own = await findTranscript(cwd, sessionId)
  let convo = own ? await buildConvo(own, maxChars) : ''

  // Prefer richer content for the model, but don't discard a thin convo — the
  // caller can still derive a heuristic title from its first user message.
  if (convo.length < MIN_CONVO_CHARS) {
    const newest = await newestInCwd(cwd)
    if (newest && newest !== own) {
      const alt = await buildConvo(newest, maxChars)
      if (alt.length > convo.length) convo = alt
    }
  }

  return convo

}
