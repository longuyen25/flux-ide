import { memo, lazy, Suspense, useEffect, useState, type DragEvent } from 'react'
import {
  useDeck,
  type Session,
  DEFAULT_EXPLORER_WIDTH,
  DEFAULT_SQL_PANE_HEIGHT
} from '../store'
import { Explorer } from './Explorer'
import { TerminalView } from './TerminalView'
import { Resizer } from './Resizer'

// Monaco is heavy (~7.5MB) — load it only when a file is actually opened, so a
// terminal-only session never pays the parse/memory cost.
const EditorView = lazy(() =>
  import('./EditorView').then((m) => ({ default: m.EditorView }))
)

// Same reasoning as EditorView — the SQL console pulls in Monaco, so a session
// that never opens it shouldn't pay for it.
const SqlConsole = lazy(() => import('./SqlConsole').then((m) => ({ default: m.SqlConsole })))

// Actions are stable in zustand, so we pull them from getState() inside handlers
// rather than subscribing. Combined with memo(), a column only re-renders when
// its own `session` object changes identity (reducers preserve identity for
// untouched sessions), instead of on every store change anywhere.
function SessionColumnInner({ session }: { session: Session }): JSX.Element {
  const explorerWidth = session.explorerWidth ?? DEFAULT_EXPLORER_WIDTH
  const flexGrow = session.flexGrow ?? 1
  const onSql = !!session.sqlActive
  const onTerminal = !onSql && session.activeFile === null
  // Console and terminal stacked in one tab. Only meaningful on the SQL tab.
  const split = onSql && !!session.sqlSplit
  const sqlPaneHeight = session.sqlPaneHeight ?? DEFAULT_SQL_PANE_HEIGHT
  // Which edge a dragged column would drop against (null = not a drop target now).
  const [dropSide, setDropSide] = useState<'before' | 'after' | null>(null)

  const DRAG_MIME = 'application/x-flux-session'

  function onHeaderDragOver(e: DragEvent<HTMLDivElement>): void {
    if (!e.dataTransfer.types.includes(DRAG_MIME)) return // not a column drag
    e.preventDefault()
    e.dataTransfer.dropEffect = 'move'
    const r = e.currentTarget.getBoundingClientRect()
    setDropSide(e.clientX < r.left + r.width / 2 ? 'before' : 'after')
  }

  function onHeaderDrop(e: DragEvent<HTMLDivElement>): void {
    const dragId = e.dataTransfer.getData(DRAG_MIME)
    setDropSide(null)
    if (!dragId) return
    e.preventDefault()
    useDeck.getState().moveSession(dragId, session.id, dropSide ?? 'before')
  }

  function closeSession(): void {
    window.api.session.kill(session.id) // shell no longer dies on unmount, so kill it here
    useDeck.getState().removeSession(session.id)
  }

  // Fetch the branch once and keep it live as HEAD changes.
  useEffect(() => {
    let alive = true
    const { setBranch } = useDeck.getState()
    window.api.git.branch(session.cwd).then((b) => {
      if (alive) setBranch(session.id, b)
    })
    const stop = window.api.git.watch(session.cwd, (b) => setBranch(session.id, b))
    return () => {
      alive = false
      stop()
    }
  }, [session.cwd, session.id])

  return (
    <div
      className="column"
      data-col-id={session.id}
      // Scaled up because flex-grow values summing to < 1 only hand out that
      // fraction of the free space: after minimizing neighbours, a lone column
      // with weight 0.6 would fill 60% of the deck and leave the rest blank.
      // Multiplying keeps the ratios and guarantees the sum is >= 1.
      style={{ flex: `${flexGrow * 1000} 1 0` }}
      // Which column ⌘L targets. Capture-phase so it registers even when the
      // click lands on the terminal canvas or Monaco, which stop propagation.
      onPointerDownCapture={() => useDeck.getState().setActiveSession(session.id)}
    >
      <div
        className={`col-header${dropSide ? ` drop-${dropSide}` : ''}`}
        onDragOver={onHeaderDragOver}
        onDragLeave={() => setDropSide(null)}
        onDrop={onHeaderDrop}
      >
        <span
          className="drag-grip"
          title="Drag to reorder"
          draggable
          onDragStart={(e) => {
            e.dataTransfer.setData(DRAG_MIME, session.id)
            e.dataTransfer.effectAllowed = 'move'
          }}
        >
          ⠿
        </span>
        <span
          className={`status-dot ${session.status ?? 'idle'}`}
          title={
            session.status === 'busy'
              ? 'Processing'
              : session.status === 'input'
                ? 'Needs your input'
                : 'Idle'
          }
        />
        <button
          className="icon-btn col-tool"
          title={session.explorerOpen ? 'Hide explorer' : 'Show explorer'}
          onClick={() => useDeck.getState().toggleExplorer(session.id)}
        >
          {session.explorerOpen ? '◨' : '▤'}
        </button>
        <div className="col-labels">
          <span className="col-title" title={session.cwd}>
            {session.name}
          </span>
          {session.branch && (
            <span className="branch" title={session.branch}>
              ⑂ {session.branch}
            </span>
          )}
        </div>
        <span className="spacer" />
        <button
          className="icon-btn"
          title="Minimize (keeps running · restore from the right pane)"
          onClick={() => useDeck.getState().minimizeSession(session.id)}
        >
          –
        </button>
        <button className="icon-btn" title="Close session (ends the shell)" onClick={closeSession}>
          ✕
        </button>
      </div>

      <div className="col-body">
        {session.explorerOpen && (
          <>
            <Explorer session={session} width={explorerWidth} />
            <Resizer
              getSize={() => session.explorerWidth ?? DEFAULT_EXPLORER_WIDTH}
              onResize={(w) => useDeck.getState().setExplorerWidth(session.id, w)}
            />
          </>
        )}

        <div className="main-area">
          <div className="tabs">
            <button
              className={`tab ${session.activeFile === null ? 'active' : ''}${
                session.status === 'input' ? ' attn' : ''
              }`}
              onClick={() => useDeck.getState().focusTerminal(session.id)}
              title={
                session.status === 'input'
                  ? `Waiting for you — ${session.title || 'Terminal'}`
                  : session.title || 'Terminal'
              }
            >
              <span className="tab-label">{session.title || 'Terminal'}</span>
            </button>
            {session.sql && (
              <button
                className={`tab ${onSql ? 'active' : ''}`}
                onClick={() => useDeck.getState().openSql(session.id)}
                title="SQL console (⌘L)"
              >
                <span className="tab-label">◧ SQL</span>
                <span
                  className="tab-close"
                  onClick={(e) => {
                    e.stopPropagation()
                    useDeck.getState().closeSql(session.id)
                  }}
                >
                  ✕
                </span>
              </button>
            )}
            {session.openFiles.map((f) => (
              <button
                key={f.path}
                className={`tab ${!onSql && session.activeFile === f.path ? 'active' : ''}`}
                onClick={() => useDeck.getState().openFile(session.id, f)}
              >
                {f.name}
                <span
                  className="tab-close"
                  onClick={(e) => {
                    e.stopPropagation()
                    useDeck.getState().closeFile(session.id, f.path)
                  }}
                >
                  ✕
                </span>
              </button>
            ))}
          </div>

          {/* Terminal stays mounted so scrollback/PTY survive tab switches.
              In split mode it's shown BELOW the console via CSS `order` rather
              than being moved in the tree — reparenting would unmount it, which
              disposes the xterm and forces a scrollback replay. */}
          <div
            className="pane"
            style={{
              display: onTerminal || split ? 'flex' : 'none',
              ...(split ? { order: 3, flex: '1 1 0' } : {})
            }}
          >
            <TerminalView session={session} />
          </div>
          {/* Console stays mounted too, so a result set and the tree's expanded
              state survive a trip to the terminal and back. */}
          {session.sql && (
            <div
              className="pane"
              style={{
                display: onSql ? 'flex' : 'none',
                ...(split ? { order: 1, flex: `0 0 ${sqlPaneHeight}px` } : {})
              }}
            >
              <Suspense fallback={<div className="editor-status">Loading SQL console…</div>}>
                <SqlConsole session={session} />
              </Suspense>
            </div>
          )}
          {split && (
            <Resizer
              axis="y"
              className="pane-splitter"
              getSize={() => sqlPaneHeight}
              onResize={(h) => useDeck.getState().setSqlPaneHeight(session.id, h)}
            />
          )}
          {!onTerminal && !onSql && session.activeFile && (
            <div className="pane">
              <Suspense fallback={<div className="editor-status">Loading editor…</div>}>
                <EditorView filePath={session.activeFile} />
              </Suspense>
            </div>
          )}

        </div>
      </div>
    </div>
  )
}

export const SessionColumn = memo(SessionColumnInner)
