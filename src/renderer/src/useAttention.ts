import { useEffect } from 'react'
import { useDeck, type Session } from './store'

// Keeps the "needs your input" state alive for *minimized* sessions.
//
// The normal detector lives in TerminalView and hangs off xterm's onBell. That
// works right up until a session is minimized, at which point the column — and
// with it the terminal, the bell handler and the status interval — unmounts, and
// the session's status freezes at whatever it last was. So a minimized session
// could sit there wanting an answer and never say so, which is precisely the
// case the flashing is for.
//
// The PTY doesn't stop, and neither does main: it sends every chunk to the
// window whether or not anything is listening. So this re-listens for the one
// signal that matters, with no terminal in the way.

// Claude Code sets the window title with OSC sequences (ESC ] … BEL), so the
// stream is full of BELs that are terminators, not bells. Stripping complete OSC
// first is the difference between this working and every session flashing
// constantly.
const OSC = /\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)/g
const MAX_CARRY = 4096

/**
 * Stateful BEL detector for one stream. Returns a function to feed chunks to;
 * it answers true when the chunk contained a real bell.
 *
 * Pulled out as a pure factory so it can be exercised directly — the OSC-vs-BEL
 * distinction is the only genuinely tricky part of this file, and it is not
 * testable through a React hook.
 */
export function makeBellDetector(): (chunk: string) => boolean {
  // Holds a partial OSC sequence that straddles a chunk boundary; without it a
  // title write split across two IPC messages reads as a bare BEL.
  let carry = ''
  return (chunk: string): boolean => {
    let s = (carry + chunk).replace(OSC, '')
    const open = s.lastIndexOf('\x1b]')
    if (open === -1) {
      carry = ''
    } else {
      carry = s.slice(open).slice(-MAX_CARRY)
      s = s.slice(0, open)
    }
    return s.includes('\x07')
  }
}

export function useMinimizedAttention(sessions: Session[]): void {
  // Subscriptions are keyed on the set of minimized ids, not the sessions array
  // — otherwise every unrelated store update (a title, a branch, a status) would
  // tear down and rebuild every listener.
  const key = sessions
    .filter((s) => s.minimized)
    .map((s) => s.id)
    .join(',')

  useEffect(() => {
    if (!key) return
    const offs = key.split(',').map((id) => {
      const sawBell = makeBellDetector()
      return window.api.session.onData(id, (data) => {
        if (!sawBell(data)) return
        // Idempotent by hand: setStatus replaces the sessions array, so firing
        // it on every bell of a chatty session would re-render the deck.
        const cur = useDeck.getState().sessions.find((x) => x.id === id)
        if (cur && cur.status !== 'input') useDeck.getState().setStatus(id, 'input')
      })
    })
    return () => offs.forEach((off) => off())
  }, [key])
}
