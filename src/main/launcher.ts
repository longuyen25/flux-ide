/**
 * `flux-open` — lets another app on this Mac open a new Flux column running Claude
 * with a chosen folder, model and first prompt.
 *
 * Generic: anything that can run a command can use it, such as a to-do board with a
 * "Start in Flux" button.
 *
 * Same shape and trust model as the SQL bridge: a 0600 unix socket in the per-user
 * /tmp/flux-<uid> directory, one newline-delimited JSON request per connection. It
 * is a SEPARATE socket from flux-sql on purpose — that one's protocol is "a session
 * id plus SQL", and mixing in a second request kind would make every flux-sql
 * change risk this path. Anything that can reach the socket could already run
 * `claude` itself, so the socket is not a security boundary; the validation below
 * exists so a malformed request fails loudly instead of opening a broken column.
 *
 * Not a custom URL scheme (flux://…): any web page can fire one, and a page that
 * can start Claude in a repo with a prompt of its choosing is a real hole. A socket
 * is only reachable by processes running as this user.
 */
import { app } from 'electron'
import net from 'node:net'
import fs from 'node:fs'
import path from 'node:path'
import { createHash } from 'node:crypto'
import { binDir } from './sqlbridge'
import type { LaunchRequest } from '../shared/ipc'

export type { LaunchRequest } from '../shared/ipc'

const MAX_PROMPT = 32 * 1024

function socketPath(): string {
  const tag = createHash('sha256').update(app.getPath('userData')).digest('hex').slice(0, 8)
  if (process.platform === 'win32') return `\\\\.\\pipe\\flux-open-${tag}`
  const uid = process.getuid?.() ?? 0
  const dir = path.join('/tmp', `flux-${uid}`)
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 })
  const st = fs.statSync(dir)
  if (st.uid !== uid) throw new Error(`Refusing to use ${dir}: owned by another user`)
  fs.chmodSync(dir, 0o700)
  return path.join(dir, `${tag}-open.sock`)
}

/** Reject anything that would open a broken or surprising column. */
export function validate(raw: unknown): LaunchRequest {
  const r = (raw ?? {}) as Record<string, unknown>
  const cwd = typeof r.cwd === 'string' ? r.cwd : ''
  if (!cwd || !path.isAbsolute(cwd)) throw new Error('cwd must be an absolute path')
  let isDir = false
  try {
    isDir = fs.statSync(cwd).isDirectory()
  } catch {
    /* missing */
  }
  if (!isDir) throw new Error(`cwd does not exist: ${cwd}`)

  const model = r.model === undefined || r.model === '' ? undefined : r.model
  // A model id or alias only: it lands on the shell command line.
  if (model !== undefined && (typeof model !== 'string' || !/^[A-Za-z0-9._\-[\]]{1,64}$/.test(model)))
    throw new Error('model must be a model id or alias like claude-opus-5-5 or opus')

  const prompt = r.prompt === undefined || r.prompt === '' ? undefined : r.prompt
  if (prompt !== undefined && typeof prompt !== 'string') throw new Error('prompt must be text')
  if (prompt && prompt.length > MAX_PROMPT) throw new Error(`prompt is over ${MAX_PROMPT} characters`)
  // claude would read a leading dash as a flag rather than the prompt.
  if (prompt && prompt.trimStart().startsWith('-')) throw new Error('prompt must not start with "-"')

  const title = typeof r.title === 'string' ? r.title.slice(0, 120) : undefined
  return { cwd, model, prompt, title }
}

export function startLauncher(open: (req: LaunchRequest) => void): string | null {
  let sock: string
  try {
    sock = socketPath()
  } catch (e) {
    console.error(`[launcher] disabled: ${(e as Error).message}`)
    return null
  }
  if (process.platform !== 'win32') {
    try {
      fs.unlinkSync(sock)
    } catch {
      /* not there */
    }
  }
  const server = net.createServer((conn) => {
    let buf = ''
    conn.on('data', (chunk) => {
      buf += chunk.toString('utf8')
      const nl = buf.indexOf('\n')
      if (nl === -1) {
        if (buf.length > MAX_PROMPT * 2) conn.end(JSON.stringify({ ok: false, error: 'Request too large' }) + '\n')
        return
      }
      const line = buf.slice(0, nl)
      buf = ''
      try {
        const req = validate(JSON.parse(line))
        open(req)
        conn.end(JSON.stringify({ ok: true }) + '\n')
      } catch (e) {
        conn.end(JSON.stringify({ ok: false, error: (e as Error).message }) + '\n')
      }
    })
    conn.on('error', () => conn.destroy())
  })
  server.on('error', (e) => console.error(`[launcher] cannot listen on ${sock}: ${(e as Error).message}`))
  server.listen(sock, () => {
    if (process.platform !== 'win32') {
      try {
        fs.chmodSync(sock, 0o600)
      } catch {
        /* best effort */
      }
    }
    writeOpenShim(sock)
  })
  return sock
}

/**
 * The `flux-open` command. Unlike flux-sql it is meant to be run from OUTSIDE Flux
 * (a launchd service has no FLUX_* env), so the socket path is baked in when Flux
 * starts and the shim is rewritten on every launch.
 */
function writeOpenShim(sock: string): void {
  const src = `#!/usr/bin/env node
// flux-open — open a new Flux column running Claude. Written by Flux at startup.
// usage: flux-open --cwd DIR [--model ID] [--title TEXT] [--prompt TEXT | --prompt-file FILE]
'use strict'
const net = require('net'), fs = require('fs')
const SOCK = ${JSON.stringify(sock)}
const a = process.argv.slice(2), req = {}
for (let i = 0; i < a.length; i++) {
  const k = a[i], v = a[i + 1]
  if (k === '--cwd') req.cwd = v
  else if (k === '--model') req.model = v
  else if (k === '--title') req.title = v
  else if (k === '--prompt') req.prompt = v
  else if (k === '--prompt-file') req.prompt = fs.readFileSync(v, 'utf8')
  else if (k === '-h' || k === '--help') { console.log('usage: flux-open --cwd DIR [--model ID] [--title T] [--prompt TEXT | --prompt-file FILE]'); process.exit(0) }
  else { console.error('flux-open: unknown argument ' + k); process.exit(2) }
  i++
}
const c = net.connect(SOCK)
let out = ''
c.on('connect', () => c.write(JSON.stringify(req) + '\\n'))
c.on('data', (d) => (out += d))
c.on('error', (e) => { console.error('flux-open: Flux is not running (' + e.message + ')'); process.exit(3) })
c.on('close', () => {
  let r = {}
  try { r = JSON.parse(out.trim() || '{}') } catch (e) {}
  if (!r.ok) { console.error('flux-open: ' + (r.error || 'no response from Flux')); process.exit(1) }
  console.log('opened')
})
`
  try {
    const dir = binDir()
    fs.mkdirSync(dir, { recursive: true })
    const file = path.join(dir, 'flux-open')
    fs.writeFileSync(file, src, { mode: 0o755 })
    fs.chmodSync(file, 0o755)
  } catch (e) {
    console.error(`[launcher] could not write flux-open: ${(e as Error).message}`)
  }
}
