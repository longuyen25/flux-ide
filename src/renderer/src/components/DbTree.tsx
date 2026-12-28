import { useEffect, useState } from 'react'
import type { ColumnMeta, TableRef } from '../../../shared/db'

/**
 * Lazy catalog → schema → object → column tree.
 *
 * Every level loads only when expanded. That's not an optimisation but a
 * requirement: this account has 22 databases and one of them has 35 schemas, so
 * eagerly walking the tree would be thousands of round-trips before the first
 * paint. Each node caches its children once fetched.
 */

type Loading = 'idle' | 'loading' | 'error'

function useLazy<T>(load: () => Promise<T>, when: boolean): {
  data: T | null
  state: Loading
  error: string
  reload: () => void
} {
  const [data, setData] = useState<T | null>(null)
  const [state, setState] = useState<Loading>('idle')
  const [error, setError] = useState('')
  const [nonce, setNonce] = useState(0)

  useEffect(() => {
    if (!when || (data !== null && nonce === 0)) return
    let alive = true
    setState('loading')
    load().then(
      (d) => {
        if (!alive) return
        setData(d)
        setState('idle')
      },
      (e: Error) => {
        if (!alive) return
        setError(e.message)
        setState('error')
      }
    )
    return () => {
      alive = false
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [when, nonce])

  return { data, state, error, reload: () => setNonce((n) => n + 1) }
}

function Spinner({ state, error }: { state: Loading; error: string }): JSX.Element | null {
  if (state === 'loading') return <div className="db-note">loading…</div>
  if (state === 'error') return <div className="db-note db-err" title={error}>failed — {error}</div>
  return null
}

function ColumnList({
  connectionId,
  t
}: {
  connectionId: string
  t: TableRef
}): JSX.Element {
  const { data, state, error } = useLazy<ColumnMeta[]>(
    () => window.api.db.columns(connectionId, t.catalog, t.schema, t.name),
    true
  )
  return (
    <div className="db-children">
      <Spinner state={state} error={error} />
      {data?.map((c) => (
        <div className="db-node db-col" key={c.name} title={`${c.name} · ${c.type}`}>
          <span className="db-col-name">{c.name}</span>
          <span className="db-col-type">{c.type}</span>
        </div>
      ))}
    </div>
  )
}

function TableNode({
  connectionId,
  t,
  onPreview
}: {
  connectionId: string
  t: TableRef
  onPreview: (t: TableRef) => void
}): JSX.Element {
  const [open, setOpen] = useState(false)
  const isView = /VIEW/i.test(t.kind)
  return (
    <div>
      <div className="db-node">
        <span className="db-twisty" onClick={() => setOpen((o) => !o)}>
          {open ? '▾' : '▸'}
        </span>
        <span className="db-icon">{isView ? '◫' : '▤'}</span>
        <span className="db-label" title={`${t.kind} · ${t.catalog}.${t.schema}.${t.name}`}>
          {t.name}
        </span>
        {/* Quick-look: fills the editor with a capped select and runs it, the way
            double-clicking a table in DataGrip opens its data. */}
        <button
          className="icon-btn db-run"
          title="Preview 100 rows"
          onClick={(e) => {
            e.stopPropagation()
            onPreview(t)
          }}
        >
          ⏵
        </button>
      </div>
      {open && <ColumnList connectionId={connectionId} t={t} />}
    </div>
  )
}

function SchemaNode({
  connectionId,
  catalog,
  schema,
  onPreview
}: {
  connectionId: string
  catalog: string
  schema: string
  onPreview: (t: TableRef) => void
}): JSX.Element {
  const [open, setOpen] = useState(false)
  const { data, state, error } = useLazy<TableRef[]>(
    () => window.api.db.tables(connectionId, catalog, schema),
    open
  )
  return (
    <div>
      <div className="db-node" onClick={() => setOpen((o) => !o)}>
        <span className="db-twisty">{open ? '▾' : '▸'}</span>
        <span className="db-icon">⌗</span>
        <span className="db-label" title={`${catalog}.${schema}`}>
          {schema}
        </span>
      </div>
      {open && (
        <div className="db-children">
          <Spinner state={state} error={error} />
          {data?.map((t) => (
            <TableNode key={t.name} connectionId={connectionId} t={t} onPreview={onPreview} />
          ))}
          {data?.length === 0 && <div className="db-note">empty</div>}
        </div>
      )}
    </div>
  )
}

function CatalogNode({
  connectionId,
  catalog,
  onPreview
}: {
  connectionId: string
  catalog: string
  onPreview: (t: TableRef) => void
}): JSX.Element {
  const [open, setOpen] = useState(false)
  const { data, state, error } = useLazy<string[]>(
    () => window.api.db.schemas(connectionId, catalog),
    open
  )
  return (
    <div>
      <div className="db-node" onClick={() => setOpen((o) => !o)}>
        <span className="db-twisty">{open ? '▾' : '▸'}</span>
        <span className="db-icon">▦</span>
        <span className="db-label" title={catalog}>
          {catalog}
        </span>
      </div>
      {open && (
        <div className="db-children">
          <Spinner state={state} error={error} />
          {data?.map((s) => (
            <SchemaNode
              key={s}
              connectionId={connectionId}
              catalog={catalog}
              schema={s}
              onPreview={onPreview}
            />
          ))}
        </div>
      )}
    </div>
  )
}

export function DbTree({
  connectionId,
  width,
  onPreview
}: {
  connectionId: string
  width: number
  onPreview: (t: TableRef) => void
}): JSX.Element {
  const [filter, setFilter] = useState('')
  // Gate on having a connection: the tab mounts before one is chosen (and before
  // auto-select resolves), and fetching with an empty id throws in main.
  const { data, state, error, reload } = useLazy<string[]>(
    () => window.api.db.catalogs(connectionId),
    !!connectionId
  )
  const shown = (data ?? []).filter((c) => c.toLowerCase().includes(filter.toLowerCase()))

  return (
    <div className="db-tree" style={{ width }}>
      <div className="db-tree-head">
        <input
          className="db-filter"
          placeholder="filter databases…"
          value={filter}
          onChange={(e) => setFilter(e.target.value)}
        />
        <button className="icon-btn" title="Reload databases" onClick={reload}>
          ↻
        </button>
      </div>
      <div className="db-tree-body">
        {!connectionId ? (
          <div className="db-note">pick a connection</div>
        ) : (
          <>
            <Spinner state={state} error={error} />
            {shown.map((c) => (
              <CatalogNode key={c} connectionId={connectionId} catalog={c} onPreview={onPreview} />
            ))}
            {data && !shown.length && <div className="db-note">no match</div>}
          </>
        )}
      </div>
    </div>
  )
}
