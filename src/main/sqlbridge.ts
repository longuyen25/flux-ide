/**
 * The `flux-sql` bridge — lets the Claude session in a column run SQL on that
 * column's console connection and read the rows back.
 *
 * Why this exists: the console already holds a live connection, so sharing it
 * lets Claude check real data without being handed credentials of its own.
 *
 * Shape: a unix socket in userData, one newline-delimited JSON request per
 * connection. A tiny node shim on the session's PATH speaks to it. Not HTTP —
 * a socket needs no port allocation and is protected by file permissions rather
 * than by a token we would have to invent and rotate.
 *
 * Trust model: the socket is 0600 and owned by the user, so anything that can
 * reach it could already run `snow` or read the private key directly. The
 * approval gate is not a security boundary — it exists so a deleting statement
 * doesn't run without the user SEEING it, which is a different problem.
 */
import { app } from 'electron'
import net from 'node:net'
import fs from 'node:fs'
import path from 'node:path'
import { createHash, randomUUID } from 'node:crypto'
import { loadConnections, registry } from './db'
import { needsApproval, isDestructive } from '../shared/sql'
import type { ApprovalAsk, BridgeActivity } from '../shared/db'

export type { ApprovalAsk, BridgeActivity } from '../shared/db'

/** Rows returned to the shim. Well under the console's cap — this lands in
 * Claude's context window, where a 10k-row result is pure waste. */
const BRIDGE_MAX_ROWS = 200

/** How long a mutating statement waits for approval before giving up. */
const APPROVAL_TIMEOUT_MS = 5 * 60 * 1000

export interface BridgeRequest {
  sessionId: string
  sql: string
}

type Hooks = {
  /** Ask the user. Resolves true to run. */
  approve: (ask: ApprovalAsk) => Promise<boolean>
  /** Tell the console what happened. */
  announce: (activity: BridgeActivity) => void
  /** Which connection a session's console is pointed at, if any. */
  connectionFor: (sessionId: string) => string | null
}

/**
 * Where the socket lives.
 *
 * NOT in userData, even though that would be the natural home: macOS caps a unix
 * socket path at ~104 bytes (sockaddr_un.sun_path), and userData is already 62
 * characters for a normal install. A longer profile path — a dev profile under a
 * temp dir, a long username — pushes it over and `listen` fails with EINVAL.
 * Measured: a 118-character path fails, so the headroom is thin enough to hit by
 * accident.
 *
 * So: a short per-user directory, with the profile path hashed into the filename
 * so a dev run and the packaged app still get separate sockets (the isolation
 * FLUX_DEV_PROFILE exists to provide).
 */
/**
 * The address the bridge is actually listening on, or '' if it never came up.
 *
 * PTY spawn reads this rather than recomputing the path: resolving it can throw
 * (a hostile /tmp entry, an un-creatable directory), and a thrown error there
 * would stop the terminal from opening at all. A session with no SQL bridge is a
 * degraded session; a session with no shell is a broken one.
 */
let listening = ''

export function activeSocket(): string {
  return listening
}

function socketPath(): string {
  const tag = createHash('sha256').update(app.getPath('userData')).digest('hex').slice(0, 8)
  // Windows has no path-length problem here: named pipes live in their own
  // namespace rather than the filesystem, and need no cleanup or mode fixing.
  if (process.platform === 'win32') return `\\\\.\\pipe\\flux-sql-${tag}`
  return path.join(runtimeDir(), `${tag}.sock`)
}

/**
 * A 0700 directory under /tmp owned by this user.
 *
 * /tmp is world-writable, so another account could pre-create this path and get
 * handed our socket. We therefore verify ownership and mode after creating it and
 * refuse to proceed otherwise, rather than trusting that nobody did.
 */
function runtimeDir(): string {
  const uid = process.getuid?.() ?? 0
  const dir = path.join('/tmp', `flux-${uid}`)
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 })
  const st = fs.statSync(dir)
  if (st.uid !== uid) throw new Error(`Refusing to use ${dir}: owned by another user`)
  fs.chmodSync(dir, 0o700)
  return dir
}

/** Directory added to each session's PATH; holds the shim. */
export function binDir(): string {
  return path.join(app.getPath('userData'), 'bin')
}

/**
 * Resolve which connection to use for a session.
 *
 * Prefers the connection that session's own console is on, so `flux-sql` and the
 * Run button always agree on role and warehouse. Falls back to the only
 * configured connection; refuses to guess between several.
 */
function resolveConnection(sessionId: string, hooks: Hooks): string {
  const bound = hooks.connectionFor(sessionId)
  if (bound) return bound
  const all = loadConnections()
  if (all.length === 1) return all[0].id
  if (!all.length) throw new Error('No Snowflake connection configured (~/.snowflake/connections.toml)')
  throw new Error(
    `Several connections are configured (${all
      .map((c) => c.id)
      .join(', ')}). Open the SQL console (⌘L) and pick one, then retry.`
  )
}

async function handle(req: BridgeRequest, hooks: Hooks): Promise<BridgeActivity> {
  const sql = req.sql.trim()
  if (!sql) throw new Error('Empty statement')

  const connectionId = resolveConnection(req.sessionId, hooks)

  if (needsApproval(sql)) {
    const ok = await hooks.approve({
      id: randomUUID(),
      sessionId: req.sessionId,
      sql,
      destructive: isDestructive(sql)
    })
    if (!ok) throw new Error('Declined in Flux — the user did not approve this statement.')
  }

  const result = await registry.run(connectionId, (db) => db.query(sql, { maxRows: BRIDGE_MAX_ROWS }))
  const db = await registry.get(connectionId)
  return { sessionId: req.sessionId, sql, result, role: db.currentRole() }
}

export function startBridge(hooks: Hooks): net.Server | null {
  let sock: string
  try {
    sock = socketPath()
  } catch (e) {
    console.error(`[sqlbridge] disabled: ${(e as Error).message}`)
    return null
  }
  // A stale socket file left by a crash makes listen() fail with EADDRINUSE.
  if (process.platform !== 'win32') {
    try {
      fs.unlinkSync(sock)
    } catch {
      /* not there — fine */
    }
  }

  const server = net.createServer((conn) => {
    let buf = ''
    conn.on('data', (chunk) => {
      buf += chunk.toString('utf8')
      const nl = buf.indexOf('\n')
      if (nl === -1) return
      const line = buf.slice(0, nl)
      buf = ''
      let req: BridgeRequest
      try {
        req = JSON.parse(line) as BridgeRequest
      } catch {
        conn.end(JSON.stringify({ ok: false, error: 'Malformed request' }) + '\n')
        return
      }
      handle(req, hooks).then(
        (activity) => {
          hooks.announce(activity)
          conn.end(JSON.stringify({ ok: true, ...activity.result, role: activity.role }) + '\n')
        },
        (e: Error) => {
          hooks.announce({ sessionId: req.sessionId, sql: req.sql, error: e.message })
          conn.end(JSON.stringify({ ok: false, error: e.message }) + '\n')
        }
      )
    })
    // A dropped client (Claude cancelled, shell killed) must not take the server
    // with it; the query itself keeps running and still shows in the console.
    conn.on('error', () => conn.destroy())
  })

  // Loud on purpose. A silent bind failure means every `flux-sql` call fails with
  // "cannot reach Flux" and nothing in the app says why — which is exactly how the
  // path-length bug above hid until it was measured.
  server.on('error', (e) =>
    console.error(`[sqlbridge] cannot listen on ${sock}: ${(e as Error).message}`)
  )
  server.listen(sock, () => {
    listening = sock
    console.error(`[sqlbridge] listening on ${sock}`)
    if (process.platform === 'win32') return
    try {
      fs.chmodSync(sock, 0o600)
    } catch {
      /* best effort */
    }
  })
  return server
}

export { APPROVAL_TIMEOUT_MS }

/**
 * The shim source, written to disk at startup rather than shipped as a separate
 * file so it can't go missing from a packaged build (no extraResources config to
 * keep in sync). Plain CommonJS with no dependencies — it runs under whatever
 * node the user's login shell provides.
 */
const SHIM = `#!/usr/bin/env node
// flux-sql — run SQL on this Flux session's Snowflake console connection.
// Written by Flux at startup; edits will be overwritten.
'use strict'
const net = require('net')

const sock = process.env.FLUX_SQL_SOCKET
const sessionId = process.env.FLUX_SESSION_ID
const args = process.argv.slice(2)

if (args.includes('-h') || args.includes('--help')) {
  console.log('usage: flux-sql "<sql>"   (or pipe SQL on stdin)')
  process.exit(0)
}
if (!sock || !sessionId) {
  console.error('flux-sql: not running inside a Flux session.')
  process.exit(2)
}

function run(sql) {
  if (!sql.trim()) {
    console.error('flux-sql: no SQL given.')
    process.exit(2)
  }
  const conn = net.connect(sock)
  let out = ''
  conn.on('connect', () => conn.write(JSON.stringify({ sessionId, sql }) + '\\n'))
  conn.on('data', (d) => (out += d.toString('utf8')))
  conn.on('error', (e) => {
    console.error('flux-sql: cannot reach Flux (' + e.message + ')')
    process.exit(2)
  })
  conn.on('close', () => {
    let res
    try {
      res = JSON.parse(out.trim() || '{}')
    } catch (e) {
      console.error('flux-sql: bad response from Flux')
      process.exit(2)
    }
    if (!res.ok) {
      console.error(res.error || 'unknown error')
      process.exit(1)
    }
    print(res)
  })
}

// Column-aligned output. Claude reads this as text, so alignment is what makes
// a wide result legible; values are truncated per column, never the row.
function print(res) {
  const cols = res.columns || []
  const rows = res.rows || []
  if (!cols.length) {
    console.log('(no columns)')
    return foot(res)
  }
  const MAX = 40
  const cell = (v) => (v === null || v === undefined ? 'NULL' : String(v))
  const clip = (s) => (s.length > MAX ? s.slice(0, MAX - 1) + '…' : s)
  const widths = cols.map((c, i) =>
    Math.max(clip(c.name).length, ...rows.map((r) => clip(cell(r[i])).length), 4)
  )
  const line = (vals) => vals.map((v, i) => clip(v).padEnd(widths[i])).join('  ').trimEnd()
  console.log(line(cols.map((c) => c.name)))
  console.log(widths.map((w) => '-'.repeat(w)).join('  '))
  for (const r of rows) console.log(line(r.map(cell)))
  foot(res)
}

function foot(res) {
  const shown = (res.rows || []).length
  const total = res.rowCount == null ? shown : res.rowCount
  const parts = [shown === total ? shown + ' row' + (total === 1 ? '' : 's') : shown + ' of ' + total + ' rows']
  if (res.elapsedMs != null) parts.push(res.elapsedMs + ' ms')
  if (res.role) parts.push(res.role)
  console.log('(' + parts.join(' · ') + ')')
  if (res.truncated) console.log('NOTE: truncated — add a LIMIT or aggregate instead.')
}

if (args.length) run(args.join(' '))
else {
  let stdin = ''
  process.stdin.on('data', (d) => (stdin += d))
  process.stdin.on('end', () => run(stdin))
}
`

/** Write (or refresh) the shim. Called on app ready, before any PTY spawns. */
export function writeShim(): void {
  const dir = binDir()
  fs.mkdirSync(dir, { recursive: true })
  const file = path.join(dir, 'flux-sql')
  fs.writeFileSync(file, SHIM, { mode: 0o755 })
  // writeFileSync honours `mode` only when creating, so re-assert it for an
  // existing file that a previous version wrote without the exec bit.
  fs.chmodSync(file, 0o755)
}
