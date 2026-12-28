import { useDeck, type Session } from '../store'

/**
 * Right-side "parking lot" for minimized sessions. Only rendered when at least
 * one session is minimized. Each row restores its session to the deck on click
 * (the PTY kept running in main, so the terminal reattaches with its scrollback).
 *
 * The pane itself collapses to a thin rail (persisted) so the deck gets those
 * 230px back when you're not using it. Collapsed still shows the count and, if
 * a parked session is asking for input, keeps flashing — the whole reason the
 * pane is visible at all is so a stashed session can't silently block.
 */
export function MinimizedPane({ sessions }: { sessions: Session[] }): JSX.Element {
  const collapsed = useDeck((s) => s.minPaneCollapsed)
  const toggle = useDeck((s) => s.toggleMinPane)
  const waiting = sessions.some((s) => s.status === 'input')

  if (collapsed) {
    return (
      <div
        className={`minimized-pane collapsed${waiting ? ' attn' : ''}`}
        title={
          waiting
            ? `${sessions.length} minimized · one is waiting for your input — click to expand`
            : `${sessions.length} minimized — click to expand`
        }
        onClick={toggle}
      >
        <span className="min-rail-count">{sessions.length}</span>
        <span className="min-rail-label">MINIMIZED</span>
      </div>
    )
  }

  return (
    <div className="minimized-pane">
      <div className="minimized-head">
        <span>MINIMIZED · {sessions.length}</span>
        <button className="icon-btn" title="Collapse this pane" onClick={toggle}>
          »
        </button>
      </div>
      <div className="minimized-list">
        {sessions.map((s) => (
          <div
            key={s.id}
            className={`min-item${s.status === 'input' ? ' attn' : ''}`}
            title={
              s.status === 'input'
                ? `${s.cwd}\nWaiting for your input — click to restore`
                : `${s.cwd}\nClick to restore`
            }
            onClick={() => useDeck.getState().restoreSession(s.id)}
          >
            <div className="min-item-main">
              <span className="min-item-name">{s.name}</span>
              {s.title && <span className="min-item-title">{s.title}</span>}
            </div>
            <div className="min-item-actions">
              {s.branch && <span className="branch" title={s.branch}>⑂ {s.branch}</span>}
              <button
                className="icon-btn"
                title="Restore to deck"
                onClick={(e) => {
                  e.stopPropagation()
                  useDeck.getState().restoreSession(s.id)
                }}
              >
                ⤢
              </button>
              <button
                className="icon-btn"
                title="Close session (ends the shell)"
                onClick={(e) => {
                  e.stopPropagation()
                  window.api.session.kill(s.id)
                  useDeck.getState().removeSession(s.id)
                }}
              >
                ✕
              </button>
            </div>
          </div>
        ))}
      </div>
    </div>
  )
}
