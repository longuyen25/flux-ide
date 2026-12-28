import sf from 'snowflake-sdk'
import fs from 'node:fs'
import type { ColumnMeta, CellValue, ConnectionConfig, Driver, QueryResult, TableRef } from './types'
import { DEFAULT_MAX_ROWS } from '../../shared/db'

// The SDK logs a chatty INFO stream to stdout, which lands in Flux's terminal
// output during dev and tells us nothing we act on.
sf.configure({ logLevel: 'ERROR' })

/** Metadata results (schemas, columns) are small but a wide table can be long. */
const META_MAX_ROWS = 50_000

/**
 * Quote an identifier for interpolation into SHOW/USE statements.
 *
 * These can't be bound as parameters, so they must be quoted. `current_available_roles()`
 * hands some names back ALREADY quoted (e.g. `"SEC-APPS-SNOWFLAKE"`), so strip an
 * existing wrapper before re-quoting or we'd ask for a role whose name literally
 * contains quote characters. Embedded quotes are doubled, per Snowflake's rules.
 */
function quoteIdent(name: string): string {
  const bare = /^".*"$/.test(name) ? name.slice(1, -1).replace(/""/g, '"') : name
  return `"${bare.replace(/"/g, '""')}"`
}

/**
 * Flatten one engine value into something the renderer can display.
 *
 * Snowflake hands back TIMESTAMP/DATE as a class instance carrying methods, and
 * Electron's structured clone drops methods — the renderer would get an object it
 * can't render. VARIANT/OBJECT/ARRAY arrive as parsed JS values, which we re-encode
 * so a cell is always a scalar the grid can put in a <td>.
 */
function normalize(v: unknown): CellValue {
  if (v === null || v === undefined) return null
  if (typeof v === 'string' || typeof v === 'number' || typeof v === 'boolean') return v
  if (typeof v === 'bigint') return v.toString() // beyond Number's safe range
  if (v instanceof Date) return v.toISOString()
  if (Buffer.isBuffer(v)) return v.toString('hex')
  // Snowflake's timestamp wrapper isn't a Date but does serialise sanely.
  const maybe = v as { toJSON?: () => unknown }
  if (typeof maybe.toJSON === 'function') {
    const j = maybe.toJSON()
    if (typeof j === 'string' || typeof j === 'number') return j
  }
  try {
    return JSON.stringify(v)
  } catch {
    return String(v)
  }
}

export class SnowflakeDriver implements Driver {
  readonly engine = 'snowflake'
  private conn: sf.Connection | null = null
  /** In-flight statements by requestId, so the UI can cancel a slow query. */
  private running = new Map<string, sf.RowStatement>()

  constructor(private cfg: ConnectionConfig) {}

  async connect(): Promise<void> {
    const privateKey = fs.readFileSync(this.cfg.privateKeyFile, 'utf8')
    const conn = sf.createConnection({
      account: this.cfg.account,
      username: this.cfg.username,
      authenticator: 'SNOWFLAKE_JWT',
      privateKey,
      role: this.cfg.role,
      warehouse: this.cfg.warehouse
    })
    await new Promise<void>((res, rej) => conn.connect((err) => (err ? rej(err) : res())))
    this.conn = conn
  }

  async close(): Promise<void> {
    const conn = this.conn
    this.conn = null
    this.running.clear()
    if (!conn) return
    await new Promise<void>((res) => conn.destroy(() => res()))
  }

  private require(): sf.Connection {
    if (!this.conn) throw new Error('Not connected')
    return this.conn
  }

  /**
   * Core execute. Streams rows so a `select *` on a huge table can be cut off at
   * `maxRows` instead of being buffered whole — the SDK's non-streaming path
   * materialises the entire result before handing it over.
   */
  private exec(
    sql: string,
    opts: { maxRows: number; asArray: boolean; requestId?: string }
  ): Promise<{ columns: ColumnMeta[]; rows: unknown[]; total: number }> {
    const conn = this.require()
    return new Promise((resolve, reject) => {
      const stmt = conn.execute({
        sqlText: sql,
        streamResult: true,
        ...(opts.asArray ? { rowMode: 'array' } : {}),
        complete: (err) => {
          if (err) {
            if (opts.requestId) this.running.delete(opts.requestId)
            return reject(err)
          }
          const columns: ColumnMeta[] = (stmt.getColumns() ?? [])
            .map((c) => ({ name: c.getName(), type: String(c.getType()).toUpperCase() }))
          const rows: unknown[] = []
          const stream = stmt.streamRows()
          const done = (e?: Error): void => {
            if (opts.requestId) this.running.delete(opts.requestId)
            if (e) reject(e)
            else resolve({ columns, rows, total: stmt.getNumRows() ?? rows.length })
          }
          stream.on('error', done)
          stream.on('data', (row: unknown) => {
            if (rows.length < opts.maxRows) rows.push(row)
            // Past the cap we keep draining rather than destroying the stream:
            // getNumRows() is what tells the UI the result was truncated, and
            // tearing the stream down mid-flight can surface as a spurious error.
          })
          stream.on('end', () => done())
        }
      })
      if (opts.requestId) this.running.set(opts.requestId, stmt)
    })
  }

  /** Metadata helper — object rows, since SHOW output is addressed by name. */
  private async showRows(sql: string): Promise<Record<string, unknown>[]> {
    const { rows } = await this.exec(sql, { maxRows: META_MAX_ROWS, asArray: false })
    return rows as Record<string, unknown>[]
  }

  async identity(): Promise<{ role: string; warehouse: string; account: string }> {
    const rows = await this.showRows(
      'select current_role() as "role", current_warehouse() as "warehouse", current_account() as "account"'
    )
    const r = rows[0] ?? {}
    return {
      role: String(r.role ?? ''),
      warehouse: String(r.warehouse ?? ''),
      account: String(r.account ?? '')
    }
  }

  async listCatalogs(): Promise<string[]> {
    const rows = await this.showRows('show databases')
    return rows.map((r) => String(r.name)).sort((a, b) => a.localeCompare(b))
  }

  async listSchemas(catalog: string): Promise<string[]> {
    const rows = await this.showRows(`show schemas in database ${quoteIdent(catalog)}`)
    return rows.map((r) => String(r.name)).sort((a, b) => a.localeCompare(b))
  }

  async listTables(catalog: string, schema: string): Promise<TableRef[]> {
    // `show objects` covers tables, views and materialised views in one call,
    // which keeps the tree to a single round-trip per schema.
    const rows = await this.showRows(
      `show objects in schema ${quoteIdent(catalog)}.${quoteIdent(schema)}`
    )
    return rows
      .map((r) => ({
        catalog,
        schema,
        name: String(r.name),
        kind: String(r.kind ?? 'TABLE')
      }))
      .sort((a, b) => a.name.localeCompare(b.name))
  }

  async listColumns(catalog: string, schema: string, table: string): Promise<ColumnMeta[]> {
    const rows = await this.showRows(
      `show columns in table ${quoteIdent(catalog)}.${quoteIdent(schema)}.${quoteIdent(table)}`
    )
    return rows.map((r) => ({
      name: String(r.column_name),
      type: shortType(String(r.data_type ?? ''))
    }))
  }

  async listRoles(): Promise<string[]> {
    const rows = await this.showRows('select current_available_roles() as "roles"')
    const raw = rows[0]?.roles
    // Returned as a JSON array in a string.
    try {
      const arr = JSON.parse(String(raw)) as string[]
      return arr.map((r) => r.replace(/^"|"$/g, '')).sort((a, b) => a.localeCompare(b))
    } catch {
      return []
    }
  }

  async listWarehouses(): Promise<string[]> {
    const rows = await this.showRows('show warehouses')
    return rows.map((r) => String(r.name)).sort((a, b) => a.localeCompare(b))
  }

  async useRole(role: string): Promise<void> {
    await this.exec(`use role ${quoteIdent(role)}`, { maxRows: 1, asArray: false })
    this.cfg = { ...this.cfg, role }
  }

  currentRole(): string {
    return this.cfg.role ?? ''
  }

  async useWarehouse(warehouse: string): Promise<void> {
    await this.exec(`use warehouse ${quoteIdent(warehouse)}`, { maxRows: 1, asArray: false })
    this.cfg = { ...this.cfg, warehouse }
  }

  async query(sql: string, opts?: { maxRows?: number; requestId?: string }): Promise<QueryResult> {
    const maxRows = opts?.maxRows ?? DEFAULT_MAX_ROWS
    const t0 = Date.now()
    const { columns, rows, total } = await this.exec(sql, {
      maxRows,
      asArray: true,
      requestId: opts?.requestId
    })
    return {
      columns,
      rows: (rows as unknown[][]).map((r) => r.map(normalize)),
      rowCount: total,
      elapsedMs: Date.now() - t0,
      truncated: total > rows.length
    }
  }

  async cancel(requestId: string): Promise<void> {
    const stmt = this.running.get(requestId)
    if (!stmt) return
    await new Promise<void>((res) => stmt.cancel(() => res()))
    this.running.delete(requestId)
  }
}

/**
 * `show columns` reports the type as a JSON blob
 * (`{"type":"TEXT","length":16777216,...}`). The tree wants a short label, so pull
 * the type out and keep the size when it's meaningful.
 */
function shortType(dataType: string): string {
  try {
    const j = JSON.parse(dataType) as {
      type?: string
      length?: number
      precision?: number
      scale?: number
    }
    const base = (j.type ?? 'UNKNOWN').toUpperCase()
    if (base === 'TEXT' && j.length && j.length < 16777216) return `TEXT(${j.length})`
    if (j.precision != null && j.scale != null) return `NUMBER(${j.precision},${j.scale})`
    return base
  } catch {
    return dataType.toUpperCase()
  }
}
