import { Fragment, useEffect } from 'react'
import { useDeck } from './store'
import { newQuickSession, openSqlConsole } from './actions'
import { getTheme } from './themes'
import { useMinimizedAttention } from './useAttention'
import { useMotionController } from './motion'
import { Toolbar } from './components/Toolbar'
import { SessionColumn } from './components/SessionColumn'
import { ColumnDivider } from './components/ColumnDivider'
import { MinimizedPane } from './components/MinimizedPane'

export default function App(): JSX.Element {
  const sessions = useDeck((s) => s.sessions)
  const themeId = useDeck((s) => s.themeId)
  const theme = getTheme(themeId)

  // A minimized session has no terminal, so nothing would notice it asking for
  // input. This watches the raw stream on their behalf.
  useMinimizedAttention(sessions)

  // ⌘J → new session. Driven by a native menu accelerator (fires even when the
  // terminal/editor has keyboard focus, which a DOM keydown listener does not).
  useEffect(() => window.api.shortcuts.onNewSession(() => newQuickSession()), [])

  // `flux-open` (called by another app or script) → a new column, focused.
  useEffect(
    () =>
      window.api.launcher.onOpen((req) => {
        const st = useDeck.getState()
        st.addSession(req.cwd, { model: req.model, prompt: req.prompt, title: req.title })
        const created = useDeck.getState().sessions.at(-1)
        if (created) st.setActiveSession(created.id)
      }),
    []
  )

  // ⌘L → SQL console. Also a menu accelerator, for the same focus reason as ⌘J.
  useEffect(() => window.api.shortcuts.onNewSql(() => openSqlConsole()), [])

  // `flux-sql` traffic. Subscribed here rather than inside SqlConsole because the
  // console may not be mounted when Claude runs something — this opens it.
  useEffect(
    () =>
      window.api.sqlbridge.onActivity((a) =>
        useDeck.getState().setSqlRun(a.sessionId, {
          sql: a.sql,
          result: a.result,
          error: a.error,
          role: a.role,
          at: Date.now()
        })
      ),
    []
  )

  useEffect(
    () =>
      window.api.sqlbridge.onAsk((ask) =>
        useDeck.getState().setSqlRun(ask.sessionId, {
          sql: ask.sql,
          askId: ask.id,
          destructive: ask.destructive,
          at: Date.now()
        })
      ),
    []
  )

  useMotionController()

  // Apply the theme: push CSS variables onto <html> and toggle native vibrancy
  // (only the glass theme uses it — flat themes stay cheap).
  useEffect(() => {
    const root = document.documentElement
    for (const [k, v] of Object.entries(theme.vars)) root.style.setProperty(k, v)
    root.dataset.theme = theme.id
    window.api.theme.setGlass(!!theme.glass)
  }, [theme])

  const visible = sessions.filter((s) => !s.minimized)
  const minimized = sessions.filter((s) => s.minimized)

  return (
    <div className="app">
      <Toolbar />
      <div className="workspace">
        <div className="deck">
          {sessions.length === 0 ? (
            <div className="empty">
              <p>No sessions yet.</p>
              <p className="hint">
                Press <strong>⌘J</strong> (or click <strong>+ New Session</strong>) and pick a
                project folder to open a Claude Code terminal with its own explorer and branch.
              </p>
            </div>
          ) : visible.length === 0 ? (
            <div className="empty">
              <p>All sessions are minimized.</p>
              <p className="hint">
                Restore one from the <strong>Minimized</strong> pane on the right, or press{' '}
                <strong>⌘J</strong> for a new session.
              </p>
            </div>
          ) : (
            visible.map((s, i) => (
              <Fragment key={s.id}>
                <SessionColumn session={s} />
                {i < visible.length - 1 && (
                  <ColumnDivider leftId={s.id} rightId={visible[i + 1].id} />
                )}
              </Fragment>
            ))
          )}
        </div>
        {minimized.length > 0 && <MinimizedPane sessions={minimized} />}
      </div>
    </div>
  )
}
