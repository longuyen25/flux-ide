import * as pty from 'node-pty'
import os from 'node:os'
import fs from 'node:fs'
import path from 'node:path'
import type { WebContents } from 'electron'
import { IPC, type CreateSessionOpts } from '../shared/ipc'
import { bootScript, claudeLaunch, shellBootArgs } from './claude'
import { hasResumableTranscript } from './transcript'
import { binDir, activeSocket } from './sqlbridge'
import { killSession, sessionName, setDescription, tmuxArgs, tmuxPath } from './tmux'

const MAX_BUFFER = 256 * 1024 // ~256KB of scrollback replayed on reattach
const FLUSH_MS = 8 // coalesce PTY output bursts into one IPC send per ~frame
const FLUSH_BYTES = 64 * 1024 // …but flush immediately once a burst gets big
// Windows-only: there is no `-l -i -c` equivalent, so that path still types the
// boot line and needs a settle delay. POSIX passes the command as argv instead
// and has no timing window at all — see shellBootArgs in claude.ts.
const SHELL_SETTLE_MS = 400

interface Session {
  proc: pty.IPty
  cwd: string // last-known working directory (tracked live)
  sender: WebContents // current renderer to stream to (swapped on reattach)
  buffer: string[] // ring of recent output for replay
  bufferBytes: number
  pending: string // output accumulated since the last flush
  flushTimer: ReturnType<typeof setTimeout> | null
  // Set when the shell is running inside tmux — the name to attach to from
  // another machine, and the binary to end it with on an explicit close.
  tmux: { bin: string; name: string } | null
}

/**
 * Owns every live PTY, independent of the UI. A terminal keeps running when its
 * column unmounts (window reload / hot-reload); the shell is only killed on an
 * explicit close or app quit. Recent output is buffered so a reattaching column
 * can replay its scrollback.
 */
export class PtyManager {
  private sessions = new Map<string, Session>()
  // Spawns in flight. Deciding resume-vs-fresh reads the transcript off disk, so
  // a session is not in `sessions` yet while that await is pending — and a second
  // create() for the same id in that gap would spawn a duplicate PTY instead of
  // reattaching. Callers arriving mid-spawn wait and then take the reattach path.
  private creating = new Map<string, Promise<void>>()
  // Ids closed while their spawn was still in flight. kill() can't find them in
  // `sessions` yet, so without this the shell would be spawned after the user
  // already closed the column and then never be reaped.
  private cancelled = new Set<string>()

  private defaultShell(): string {
    if (process.platform === 'win32') return process.env.COMSPEC || 'powershell.exe'
    return process.env.SHELL || '/bin/zsh'
  }

  private appendBuffer(s: Session, data: string): void {
    s.buffer.push(data)
    s.bufferBytes += data.length
    while (s.bufferBytes > MAX_BUFFER && s.buffer.length > 1) {
      s.bufferBytes -= s.buffer.shift()!.length
    }
  }

  /**
   * Create a new PTY, or — if one already exists for this id (a reattach after
   * reload) — repoint it at the new renderer and replay its buffered scrollback.
   */
  create(sender: WebContents, opts: CreateSessionOpts): void {
    const existing = this.sessions.get(opts.id)
    if (existing) {
      existing.sender = sender
      const replay = existing.buffer.join('')
      if (replay && !sender.isDestroyed()) sender.send(IPC.session.data(opts.id), replay)
      if (opts.cols && opts.rows) this.resize(opts.id, opts.cols, opts.rows)
      return
    }

    // A spawn for this id is already underway — let it finish, then reattach to it.
    const inflight = this.creating.get(opts.id)
    if (inflight) {
      void inflight.then(() => this.create(sender, opts))
      return
    }

    // Never rejects: a failed spawn must still clear `creating`, or the id would
    // be wedged and every later create() would await a promise that's already done
    // while no PTY exists.
    const p = this.spawn(sender, opts)
      .catch(() => {
        this.cancelled.delete(opts.id)
      })
      .finally(() => this.creating.delete(opts.id))
    this.creating.set(opts.id, p)
  }

  /**
   * Resolve what to boot, then spawn the PTY with it. The boot command is decided
   * BEFORE the spawn so it can be handed to the shell as an argument rather than
   * typed into it after the fact.
   */
  private async spawn(sender: WebContents, opts: CreateSessionOpts): Promise<void> {
    const shell = opts.shell || this.defaultShell()

    // node-pty can't chdir into a missing directory — the shell would exit
    // instantly ("[session ended]"). This happens when a persisted/home-base cwd
    // doesn't exist on this machine (e.g. an app shared with a teammate whose
    // layout differs). Fall back to the home dir so the terminal still opens.
    let cwd = opts.cwd || os.homedir()
    try {
      if (!fs.statSync(cwd).isDirectory()) cwd = os.homedir()
    } catch {
      cwd = os.homedir()
    }

    // Resolved before the spawn (it reads the transcript off disk) so it can be
    // passed as the shell's argument. Null = plain terminal, nothing to boot.
    const boot = await this.resolveBoot(cwd, opts)

    // Closed while we were reading the transcript — don't spawn a shell nobody
    // is attached to.
    if (this.cancelled.delete(opts.id)) return

    const win = process.platform === 'win32'
    // No tmux on Windows, and none on a machine that hasn't installed it — both
    // fall back to the shell Flux has always spawned.
    const tmux = win ? null : await tmuxPath(shell)

    // The tmux lookup runs a login shell, so it's another await to be closed
    // across — same reasoning as the transcript read above.
    if (this.cancelled.delete(opts.id)) return

    // Strip Claude Code's session-scoped env markers so every session Flux
    // spawns is a fresh TOP-LEVEL claude session. If Flux itself was launched
    // from within a Claude Code session (or any process carries these), an
    // inherited CLAUDE_CODE_CHILD_SESSION makes the new session a "child" with
    // transcript saving OFF — which breaks --resume AND the tab summaries (no
    // <uuid>.jsonl is ever written). The login shell (-l) re-adds any of these
    // the user legitimately sets in their profile.
    const env: Record<string, string> = { ...process.env, TERM: 'xterm-256color' } as Record<
      string,
      string
    >
    for (const k of Object.keys(env)) {
      if (k.startsWith('CLAUDE') || k === 'AI_AGENT') delete env[k]
    }

    // The `flux-sql` bridge. FLUX_SESSION_ID is what ties a query back to THIS
    // column's console connection, so the shim needs no arguments to find it.
    // The shim dir goes on PATH via a prepend: a login shell that rebuilds PATH
    // usually does so by appending to the inherited value, so this survives —
    // and the system prompt names the command, so a shell that clobbers PATH
    // entirely just yields "command not found" rather than silent wrong behaviour.
    env.FLUX_SESSION_ID = opts.id
    env.FLUX_SQL_SOCKET = activeSocket()
    env.PATH = `${binDir()}${path.delimiter}${env.PATH ?? ''}`

    // Login shell so the user's full PATH (claude, dbt, git) is available.
    const name = tmux ? sessionName(opts.id, cwd) : null
    const args =
      tmux && name
        ? tmuxArgs(tmux, shell, name, cwd, bootScript(shell, boot), {
            // Only the values that are per-session. Everything else the pane
            // needs comes from the login shell inside it.
            FLUX_SESSION_ID: env.FLUX_SESSION_ID,
            FLUX_SQL_SOCKET: env.FLUX_SQL_SOCKET,
            PATH: env.PATH
          })
        : win
          ? []
          : boot
            ? shellBootArgs(shell, boot)
            : ['-l']

    const proc = pty.spawn(shell, args, {
      name: 'xterm-256color',
      cols: opts.cols ?? 80,
      rows: opts.rows ?? 24,
      cwd,
      env
    })

    const session: Session = {
      proc,
      cwd,
      sender,
      buffer: [],
      bufferBytes: 0,
      pending: '',
      flushTimer: null,
      tmux: tmux && name ? { bin: tmux, name } : null
    }
    this.sessions.set(opts.id, session)

    // Coalesce output: a fullscreen TUI repaints in bursts of many tiny chunks,
    // and one IPC message + xterm write per chunk (×N sessions) is the app's
    // main runtime cost. Accumulate and flush once per ~frame instead.
    const flush = (): void => {
      if (session.flushTimer) {
        clearTimeout(session.flushTimer)
        session.flushTimer = null
      }
      if (!session.pending) return
      const data = session.pending
      session.pending = ''
      if (!session.sender.isDestroyed()) session.sender.send(IPC.session.data(opts.id), data)
    }

    proc.onData((data) => {
      this.appendBuffer(session, data)
      session.pending += data
      if (session.pending.length >= FLUSH_BYTES) flush()
      else if (!session.flushTimer) session.flushTimer = setTimeout(flush, FLUSH_MS)
    })
    proc.onExit(({ exitCode }) => {
      flush() // deliver any buffered tail before the exit notice
      if (!session.sender.isDestroyed()) session.sender.send(IPC.session.exit(opts.id), exitCode)
      this.sessions.delete(opts.id)
    })

    // POSIX already booted via argv (see args, above). Windows has no equivalent,
    // so it still types the line and still needs the shell to have settled.
    if (win && boot) {
      setTimeout(() => {
        if (this.sessions.has(opts.id)) proc.write(boot + '\r')
      }, SHELL_SETTLE_MS)
    }
  }

  /**
   * What to run when this session's shell comes up, or null for a plain terminal.
   *
   * For a Claude session: if a transcript already exists for this id under cwd
   * (e.g. the machine logged out and killed the PTY), boot with `--resume` to
   * restore the conversation, otherwise start a fresh `--session-id` session. A
   * generic bootCommand (rare) is used as-is.
   *
   * A resumed session used to get an automatic `/compact` once its output fell
   * quiet, to shrink the restored context. That's gone: it fired on every single
   * reopen, so simply relaunching Flux silently summarised away conversations
   * that were still being worked in. Compaction is the user's call now.
   */
  private async resolveBoot(cwd: string, opts: CreateSessionOpts): Promise<string | null> {
    if (opts.claudeSessionId === undefined) return opts.bootCommand || null
    const sessionId = opts.claudeSessionId
    const resume = sessionId ? await hasResumableTranscript(cwd, sessionId) : false
    return claudeLaunch(sessionId, resume, { model: opts.model, prompt: opts.prompt })
  }

  /**
   * Label a session with what it's working on (the tab summary). Fire-and-forget
   * and idempotent — the renderer re-sends this whenever the summary changes and
   * whenever a column mounts, so a restart relabels everything it restored.
   */
  describe(id: string, label: string): void {
    const s = this.sessions.get(id)
    if (s?.tmux) setDescription(s.tmux.bin, s.tmux.name, label)
  }

  write(id: string, data: string): void {
    this.sessions.get(id)?.proc.write(data)
  }

  resize(id: string, cols: number, rows: number): void {
    const s = this.sessions.get(id)
    if (s && cols > 0 && rows > 0) {
      try {
        s.proc.resize(cols, rows)
      } catch {
        /* proc gone */
      }
    }
  }

  /** Explicit close (user clicked ✕). Detach never kills; only this does. */
  kill(id: string, endTmux = true): void {
    // Still spawning — flag it so the spawn aborts instead of leaking a shell.
    if (this.creating.has(id)) this.cancelled.add(id)
    const s = this.sessions.get(id)
    if (!s) return
    if (s.flushTimer) clearTimeout(s.flushTimer)
    // Killing the PTY only detaches the tmux client; the session (and Claude
    // inside it) would keep running with nothing attached to it. A close means
    // closed, so end it explicitly.
    if (s.tmux && endTmux) killSession(s.tmux.bin, s.tmux.name)
    try {
      s.proc.kill()
    } catch {
      /* already gone */
    }
    this.sessions.delete(id)
  }

  /**
   * App quit / last window closed. This is NOT the same as closing a column:
   * under tmux the shells are left running and merely detached, so quitting Flux
   * doesn't end a night's work — you can pick the same sessions up from a phone,
   * and the next launch reattaches to them instead of asking Claude to --resume
   * from a transcript. Without tmux this is unchanged: the shells die, as they
   * always have.
   */
  killAll(): void {
    for (const id of [...this.creating.keys()]) this.cancelled.add(id)
    for (const id of [...this.sessions.keys()]) this.kill(id, false)
  }
}
