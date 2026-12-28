import { useCallback, useEffect, useRef, useState } from 'react'
// Must precede the <Editor> mount — configures Monaco to load from the bundle
// instead of a CDN the CSP blocks. See monacoSetup.ts.
import '../monacoSetup'
import Editor, { type OnMount } from '@monaco-editor/react'
import type { editor as MonacoEditor } from 'monaco-editor'
import { useDeck, type Session } from '../store'
import { statementAt } from '../../../shared/sql'
import { DbTree } from './DbTree'
import { ResultGrid } from './ResultGrid'
import { Resizer } from './Resizer'
import type { ConnectionInfo, QueryResult, TableRef } from '../../../shared/db'

const DEFAULT_TREE_WIDTH = 240

/**
 * The SQL console tab: database tree, editor, results.
 *
 * Lives inside a session column (rather than app-wide) so it sits beside the
 * Claude session that will draft into it, and shares that session's identity.
 * Everything you type here runs with no guardrail, by explicit choice — the
 * confirmation gate applies to Claude's own runs, not yours.
 */
export function SqlConsole({ session }: { session: Session }): JSX.Element {
  const sql = session.sql?.sql ?? ''
  const connectionId = session.sql?.connectionId ?? null

  const [connections, setConnections] = useState<ConnectionInfo[]>([])
  const [active, setActive] = useState<ConnectionInfo | null>(null)
  const [roles, setRoles] = useState<string[]>([])
  const [warehouses, setWarehouses] = useState<string[]>([])
  const [connecting, setConnecting] = useState(false)
  const [running, setRunning] = useState(false)
  const [result, setResult] = useState<QueryResult | null>(null)
  const [error, setError] = useState('')
  const [treeWidth, setTreeWidth] = useState(DEFAULT_TREE_WIDTH)
  const editorRef = useRef<MonacoEditor.IStandaloneCodeEditor | null>(null)
  const requestId = useRef(0)

  // Discover connections once. If there's exactly one (the normal case for a
  // single CLI profile) select it, so ⌘L lands on something usable immediately.
  useEffect(() => {
    window.api.db.connections().then((list) => {
      setConnections(list)
      if (!connectionId && list.length === 1) {
        useDeck.getState().setSqlConnection(session.id, list[0].id)
      }
    })
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  // Publish this console's connection so `flux-sql` runs on the same one — and
  // so Claude's queries inherit a role you switched here.
  useEffect(() => {
    window.api.db.bindSession(session.id, connectionId)
  }, [session.id, connectionId])

  // `sqlRun` only ever holds a pending approval `ask` (see store.setSqlRun) —
  // Claude's background queries never touch this console's own buffer or
  // result grid. The ask's SQL renders in its own banner below, not here.
  const run$ = session.sqlRun

  // Connect (and load the picker options) whenever the chosen connection changes.
  useEffect(() => {
    if (!connectionId) return
    let alive = true
    setConnecting(true)
    setError('')
    window.api.db
      .connect(connectionId)
      .then(async (info) => {
        if (!alive) return
        setActive(info)
        setConnecting(false)
        const [r, w] = await Promise.all([
          window.api.db.roles(connectionId),
          window.api.db.warehouses(connectionId)
        ])
        if (!alive) return
        setRoles(r)
        setWarehouses(w)
      })
      .catch((e: Error) => {
        if (!alive) return
        setConnecting(false)
        setError(e.message)
      })
    return () => {
      alive = false
    }
  }, [connectionId])

  const run = useCallback(
    async (text: string) => {
      if (!connectionId || !text.trim()) return
      const id = `${session.id}:${++requestId.current}`
      setRunning(true)
      setError('')
      try {
        const res = await window.api.db.query(connectionId, text, { requestId: id })
        setResult(res)
      } catch (e) {
        setError((e as Error).message)
        setResult(null)
      } finally {
        setRunning(false)
      }
    },
    [connectionId, session.id]
  )

  /** ⌘↵ — run the statement the cursor is sitting in. */
  const runAtCursor = useCallback(() => {
    const ed = editorRef.current
    if (!ed) return
    const model = ed.getModel()
    const pos = ed.getPosition()
    if (!model || !pos) return
    const stmt = statementAt(model.getValue(), model.getOffsetAt(pos))
    if (stmt) void run(stmt.text)
  }, [run])

  const onMount: OnMount = (ed, monaco) => {
    editorRef.current = ed
    ed.addCommand(monaco.KeyMod.CtrlCmd | monaco.KeyCode.Enter, () => runAtCursor())
    // ⇧⌘↵ runs the whole buffer, for a multi-statement script.
    ed.addCommand(monaco.KeyMod.CtrlCmd | monaco.KeyMod.Shift | monaco.KeyCode.Enter, () =>
      run(ed.getValue())
    )
  }

  async function cancel(): Promise<void> {
    if (!connectionId) return
    await window.api.db.cancel(connectionId, `${session.id}:${requestId.current}`)
  }

  /** Tree quick-look: replace the buffer with a capped select and run it. */
  function preview(t: TableRef): void {
    const text = `select *\nfrom "${t.catalog}"."${t.schema}"."${t.name}"\nlimit 100;`
    useDeck.getState().setSqlText(session.id, text)
    editorRef.current?.setValue(text)
    void run(text)
  }

  async function switchRole(role: string): Promise<void> {
    if (!connectionId) return
    await window.api.db.useRole(connectionId, role)
    // Re-read identity rather than assuming — the role may not have taken.
    const info = await window.api.db.connect(connectionId)
    setActive(info)
  }

  async function switchWarehouse(warehouse: string): Promise<void> {
    if (!connectionId) return
    await window.api.db.useWarehouse(connectionId, warehouse)
    const info = await window.api.db.connect(connectionId)
    setActive(info)
  }

  return (
    <div className="sqlc">
      <div className="sqlc-head">
        <select
          className="sqlc-select"
          value={connectionId ?? ''}
          onChange={(e) => useDeck.getState().setSqlConnection(session.id, e.target.value)}
          title="Connection"
        >
          <option value="">— connection —</option>
          {connections.map((c) => (
            <option key={c.id} value={c.id}>
              {c.label}
            </option>
          ))}
        </select>

        <select
          className="sqlc-select"
          value={active?.role ?? ''}
          disabled={!active}
          onChange={(e) => void switchRole(e.target.value)}
          title="Role — applies to every SQL tab on this connection"
        >
          {!active && <option value="">role</option>}
          {roles.map((r) => (
            <option key={r} value={r}>
              {r}
            </option>
          ))}
        </select>

        <select
          className="sqlc-select"
          value={active?.warehouse ?? ''}
          disabled={!active}
          onChange={(e) => void switchWarehouse(e.target.value)}
          title="Warehouse"
        >
          {!active && <option value="">warehouse</option>}
          {warehouses.map((w) => (
            <option key={w} value={w}>
              {w}
            </option>
          ))}
        </select>

        <span className="spacer" />

        <button
          className={`sqlc-btn${session.sqlSplit ? ' sqlc-btn-on' : ''}`}
          onClick={() => useDeck.getState().toggleSqlSplit(session.id)}
          title={
            session.sqlSplit
              ? 'Hide the terminal — the Claude session keeps running'
              : 'Show the terminal under the console, to talk to Claude while reading results'
          }
        >
          ◫ Terminal
        </button>

        {running ? (
          <button className="sqlc-btn sqlc-cancel" onClick={() => void cancel()}>
            ■ Cancel
          </button>
        ) : (
          <button
            className="sqlc-btn sqlc-run"
            onClick={runAtCursor}
            disabled={!active}
            title="Run the statement at the cursor (⌘↵) · whole buffer (⇧⌘↵)"
          >
            ▶ Run
          </button>
        )}
      </div>

      <div className="sqlc-body">
        <DbTree
          key={connectionId ?? 'none'}
          connectionId={connectionId ?? ''}
          width={treeWidth}
          onPreview={preview}
        />
        <Resizer
          getSize={() => treeWidth}
          onResize={(w) => setTreeWidth(Math.max(140, Math.min(560, w)))}
        />

        <div className="sqlc-main">
          {run$?.askId && (
            <div className={`sqlc-ask${run$.destructive ? ' destructive' : ''}`}>
              <div className="sqlc-ask-head">
                {run$.destructive
                  ? 'Claude wants to run a statement that DESTROYS data'
                  : 'Claude wants to run a statement that writes'}
                {active && <span className="sqlc-ask-role">as {active.role}</span>}
              </div>
              <pre className="sqlc-ask-sql">{run$.sql}</pre>
              <div className="sqlc-ask-btns">
                <button
                  className="sqlc-btn sqlc-approve"
                  onClick={() => {
                    window.api.sqlbridge.decide(run$.askId as string, true)
                    useDeck.getState().clearSqlRun(session.id)
                  }}
                >
                  Run it
                </button>
                <button
                  className="sqlc-btn"
                  onClick={() => {
                    window.api.sqlbridge.decide(run$.askId as string, false)
                    useDeck.getState().clearSqlRun(session.id)
                  }}
                >
                  Decline
                </button>
                <span className="sqlc-hint">
                  No answer within 5 minutes declines it.
                </span>
              </div>
            </div>
          )}

          <div className="sqlc-editor">
            {connecting && <div className="sqlc-note">connecting…</div>}
            <Editor
              theme="vs-dark"
              language="sql"
              path={`sql://${session.id}`}
              value={sql}
              onMount={onMount}
              onChange={(v) => useDeck.getState().setSqlText(session.id, v ?? '')}
              options={{
                fontSize: 12,
                minimap: { enabled: false },
                automaticLayout: true,
                scrollBeyondLastLine: false,
                tabSize: 2
              }}
            />
          </div>

          <div className="sqlc-status">
            {error ? (
              <span className="sqlc-err">{error}</span>
            ) : running ? (
              <span>running…</span>
            ) : result ? (
              <span>
                {result.rows.length.toLocaleString()} of {result.rowCount.toLocaleString()} rows ·{' '}
                {result.elapsedMs.toLocaleString()} ms
                {result.truncated && (
                  <span className="sqlc-warn"> · truncated at {result.rows.length} — add a LIMIT</span>
                )}
              </span>
            ) : (
              <span className="sqlc-hint">⌘↵ run statement · ⇧⌘↵ run all</span>
            )}
            {active && (
              <span className="sqlc-ident">
                {active.role} · {active.warehouse}
              </span>
            )}
          </div>

          <div className="sqlc-results">
            {result ? (
              <ResultGrid result={result} />
            ) : (
              <div className="sqlc-note">no results yet</div>
            )}
          </div>
        </div>
      </div>
    </div>
  )
}
