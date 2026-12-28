import { useEffect, useRef } from 'react'
import { Terminal } from '@xterm/xterm'
import { FitAddon } from '@xterm/addon-fit'
import { WebLinksAddon } from '@xterm/addon-web-links'
import { WebglAddon } from '@xterm/addon-webgl'
import { useDeck, type Session, type SessionStatus } from '../store'
import { getTheme } from '../themes'
import { motionOff, onMotionChange } from '../motion'

const BUSY_WINDOW_MS = 900 // output within this window = actively processing

/**
 * One xterm terminal bound to one PTY in the main process. The PTY OUTLIVES this
 * component — unmount only detaches. Also derives a coarse session status from
 * the stream so the header can show an activity dot:
 *   busy (red)  — output flowing (Claude is working)
 *   input (yellow) — terminal rang the bell (Claude wants your attention)
 *   idle (green) — quiet, nothing pending
 */
export function TerminalView({ session }: { session: Session }): JSX.Element {
  const hostRef = useRef<HTMLDivElement>(null)
  const termRef = useRef<Terminal | null>(null)
  const themeId = useDeck((s) => s.themeId)

  useEffect(() => {
    const host = hostRef.current
    if (!host) return

    const term = new Terminal({
      fontFamily: 'Menlo, "SF Mono", Monaco, monospace',
      fontSize: 12,
      // Blink is switched on only while this terminal has focus and calm mode
      // is off (see applyBlink): each blinking cursor redraws twice a second.
      cursorBlink: false,
      allowProposedApi: true,
      // Opaque terminal — allowTransparency kills xterm's fast render path.
      scrollback: 8000,
      // Hold ⌥ (Option) to select text even when Claude's fullscreen TUI has
      // mouse tracking on — otherwise a drag is forwarded to the app as mouse
      // events and never becomes a selection (macOS terminal convention).
      macOptionClickForcesSelection: true,
      rightClickSelectsWord: true,
      theme: getTheme(useDeck.getState().themeId).term
    })
    termRef.current = term
    const fit = new FitAddon()
    term.loadAddon(fit)
    // Pass the real URL to window.open so main's setWindowOpenHandler can route
    // it to the OS browser. The default handler calls window.open() with no URL
    // (a blank window), which our handler denies — so the link never opened.
    term.loadAddon(new WebLinksAddon((_event, uri) => window.open(uri, '_blank')))
    term.open(host)

    // GPU renderer — big throughput win for Claude's constant redraws. Falls
    // back to the DOM renderer automatically if the WebGL context is lost.
    try {
      const webgl = new WebglAddon()
      webgl.onContextLoss(() => webgl.dispose())
      term.loadAddon(webgl)
    } catch {
      /* WebGL unavailable — DOM renderer stays */
    }
    // The fit addon sizes rows off xterm's fractional CSS cell height, but the
    // WebGL renderer rounds every row up to whole device pixels. On a 2x display
    // that rounding accumulates — 60 rows of +0.1px is +6px — so the screen ends
    // up taller than the host and its last line is clipped by `overflow: hidden`.
    // Resizing doesn't clear it, because the next fit makes the same arithmetic error.
    //
    // So: fit, then measure what was actually rendered, and give back a row if it
    // doesn't fit.
    const fitToHost = (): void => {
      fit.fit()
      const screen = host.querySelector<HTMLElement>('.xterm-screen')
      const pad = getComputedStyle(host)
      const available =
        host.clientHeight - parseFloat(pad.paddingTop) - parseFloat(pad.paddingBottom)
      if (screen && screen.offsetHeight > available && term.rows > 1) {
        term.resize(term.cols, term.rows - 1)
      }
    }
    fitToHost()

    // ---- status detection + summary trigger ----
    // The immutable launch dir = where Claude's transcript lives. NOT session.cwd,
    // which the explorer/cd-detection re-point freely (breaking resume/summaries).
    const launchCwd = session.launchCwd ?? session.cwd
    const lastActivity = { t: 0 }
    const needsInput = { v: false }
    const lastMouse = { t: 0 } // when we last sent a mouse event to the PTY
    let lastSummary = 0
    let pushed: SessionStatus | null = null
    const pushStatus = (): void => {
      const next: SessionStatus = needsInput.v
        ? 'input'
        : Date.now() - lastActivity.t < BUSY_WINDOW_MS
          ? 'busy'
          : 'idle'
      if (next !== pushed) {
        // A turn just ended (was working, now settled) → refresh the intent
        // summary from the transcript via the local model. Throttled.
        if (pushed === 'busy' && next !== 'busy' && Date.now() - lastSummary > 90_000) {
          lastSummary = Date.now()
          window.api.summary.request(launchCwd, session.claudeSessionId).then((title) => {
            if (title) useDeck.getState().setTitle(session.id, title)
          })
        }
        pushed = next
        useDeck.getState().setStatus(session.id, next)
      }
    }
    // Event-driven, not polled: output marks busy at once, and one timer per
    // quiet spell flips it back to idle. A 350ms poll per terminal kept the
    // renderer waking ~3x a second per column even when nothing was happening.
    let idleTimer: ReturnType<typeof setTimeout> | null = null
    const checkIdle = (): void => {
      idleTimer = null
      const left = BUSY_WINDOW_MS - (Date.now() - lastActivity.t)
      if (left > 0) idleTimer = setTimeout(checkIdle, left + 10)
      else pushStatus()
    }
    const noteActivity = (): void => {
      lastActivity.t = Date.now()
      if (pushed !== 'busy' && !needsInput.v) pushStatus()
      if (!idleTimer) idleTimer = setTimeout(checkIdle, BUSY_WINDOW_MS + 10)
    }
    pushStatus()

    // ---- cursor blink: only the terminal you're typing in, only when not calm ----
    let termFocused = false
    const applyBlink = (): void => {
      const want = termFocused && !motionOff()
      if (term.options.cursorBlink !== want) term.options.cursorBlink = want
    }
    const onTermFocus = (): void => {
      termFocused = true
      applyBlink()
    }
    const onTermBlur = (): void => {
      termFocused = false
      applyBlink()
    }
    term.textarea?.addEventListener('focus', onTermFocus)
    term.textarea?.addEventListener('blur', onTermBlur)
    const offMotion = onMotionChange(applyBlink)

    // Populate the tab promptly. Idle/resumed sessions never hit a busy→idle
    // transition, so fire one summary shortly after mount (a resumed session's
    // transcript already exists). Shares the lastSummary throttle with the
    // busy→idle path so the two don't double-fire.
    const initialSummary = setTimeout(() => {
      if (Date.now() - lastSummary < 90_000) return
      lastSummary = Date.now()
      window.api.summary.request(launchCwd, session.claudeSessionId).then((title) => {
        if (title) useDeck.getState().setTitle(session.id, title)
      })
    }, 2500)

    // ---- working-directory detection ----
    // Claude runs `cd <dir> && cmd` in throwaway subshells, so the login shell's
    // cwd never moves. Instead we read cd targets out of the visible stream and
    // re-root the explorer at that dir's git repo root.
    let home = ''
    window.api.app.home().then((h) => (home = h))
    let currentDir = session.cwd
    let cdTail = ''
    let lastCandidate = ''
    let cdTimer: ReturnType<typeof setTimeout> | null = null
    const cdRe = /(?:^|[\s;&|])cd\s+(~?[^\s;&|'"()<>]+)/g
    const scanForCd = (chunk: string): void => {
      if (!chunk.includes('cd ')) return
      const clean = chunk
        .replace(/\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)/g, '') // OSC
        .replace(/\x1b\[[0-9;?]*[ -/]*[@-~]/g, '') // CSI
      cdTail = (cdTail + clean).slice(-4096)
      let m: RegExpExecArray | null
      let last: string | null = null
      cdRe.lastIndex = 0
      while ((m = cdRe.exec(cdTail))) last = m[1]
      if (!last || last === lastCandidate) return
      lastCandidate = last
      let p = last
      if (p === '~') p = home
      else if (p.startsWith('~/')) p = home + p.slice(1)
      else if (!p.startsWith('/')) p = `${currentDir}/${p}`
      if (cdTimer) clearTimeout(cdTimer)
      cdTimer = setTimeout(async () => {
        const root = await window.api.fs.projectRoot(p)
        if (root && root !== currentDir) {
          currentDir = root
          useDeck.getState().setCwd(session.id, root)
        }
      }, 250)
    }

    // Register stream listeners BEFORE create() so a reattach replay isn't missed.
    const offData = window.api.session.onData(session.id, (data) => {
      // Ignore output that's just the TUI repainting in response to mouse
      // motion (hover) — otherwise the status dot flickers red as you move over
      // the terminal. Real work isn't preceded by a mouse event.
      if (Date.now() - lastMouse.t > 160) noteActivity()
      scanForCd(data)
      term.write(data)
    })
    const offExit = window.api.session.onExit(session.id, () =>
      term.write('\r\n\x1b[90m[session ended — close and reopen to restart]\x1b[0m\r\n')
    )

    // Copy-on-select: highlighting text copies it straight to the clipboard, so
    // ⌥+drag is all you need — no Cmd+C. xterm's selection lives on the canvas
    // and is invisible to the menu's Copy role (which reads the DOM selection),
    // so we copy it ourselves. Debounced so a drag doesn't hammer the clipboard.
    let selTimer: ReturnType<typeof setTimeout> | null = null
    const selDisp = term.onSelectionChange(() => {
      if (selTimer) clearTimeout(selTimer)
      selTimer = setTimeout(() => {
        const sel = term.getSelection()
        if (sel) navigator.clipboard?.writeText(sel).catch(() => {})
      }, 120)
    })

    // NOTE: we intentionally do NOT mirror Claude Code's OSC terminal title into
    // the tab. Recent Claude versions set it to the folder name (redundant with
    // the column header) and it would overwrite the local-model intent summary,
    // which is the whole point of the tab label. The summarizer (above) is the
    // sole writer of session.title.
    // Bell = Claude wants attention / input. Cleared when the user types back.
    const bellDisp = term.onBell(() => {
      needsInput.v = true
      pushStatus()
    })
    const inputDisp = term.onData((data) => {
      // Mouse events (SGR `ESC[<…` / X10 `ESC[M…`) shouldn't count as the user
      // answering a prompt, nor should the resulting repaint read as "busy".
      if (/\x1b\[(M|<)/.test(data)) {
        lastMouse.t = Date.now()
      } else if (needsInput.v) {
        needsInput.v = false
        pushStatus()
      }
      window.api.session.write(session.id, data)
    })

    window.api.session.create({
      id: session.id,
      cwd: launchCwd, // spawn/resume in the immutable launch dir, not the drifting cwd
      cols: term.cols,
      rows: term.rows,
      // Every freshly-spawned terminal is a Claude session. main picks
      // resume-vs-fresh from this id's transcript and only boots on a real
      // spawn, not on reattach, so reloads won't relaunch it.
      claudeSessionId: session.claudeSessionId,
      model: session.launchModel,
      prompt: session.launchPrompt
    })
    // One shot: main has the prompt now. Clearing it means a later relaunch (Flux
    // restarted before Claude wrote a transcript) can't start the work over.
    if (session.launchPrompt) useDeck.getState().clearLaunchPrompt(session.id)

    // Coalesce resize bursts (drag, window resize) to one fit per frame.
    let rafId = 0
    const ro = new ResizeObserver(() => {
      if (rafId) return
      rafId = requestAnimationFrame(() => {
        rafId = 0
        try {
          fitToHost()
          window.api.session.resize(session.id, term.cols, term.rows)
        } catch {
          /* pane hidden / zero-size */
        }
      })
    })
    ro.observe(host)

    return () => {
      // Detach only — do NOT kill the PTY. It keeps running in the main process.
      if (idleTimer) clearTimeout(idleTimer)
      term.textarea?.removeEventListener('focus', onTermFocus)
      term.textarea?.removeEventListener('blur', onTermBlur)
      offMotion()
      clearTimeout(initialSummary)
      if (rafId) cancelAnimationFrame(rafId)
      if (cdTimer) clearTimeout(cdTimer)
      if (selTimer) clearTimeout(selTimer)
      offData()
      offExit()
      selDisp.dispose()
      bellDisp.dispose()
      inputDisp.dispose()
      ro.disconnect()
      term.dispose()
      termRef.current = null
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  // Re-label the tmux session whenever this column mounts. setTitle only fires
  // when a NEW summary is generated, so without this a restored session keeps
  // the label it had before the restart — or none at all, if it was restored
  // from a persisted title that main never saw.
  useEffect(() => {
    if (session.title) window.api.session.describe(session.id, session.title)
  }, [session.id, session.title])

  // Recolor the live terminal when the theme changes.
  useEffect(() => {
    if (termRef.current) termRef.current.options.theme = getTheme(themeId).term
  }, [themeId])

  return <div className="terminal-host" ref={hostRef} />
}
