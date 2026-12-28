/**
 * Types that cross the IPC boundary for the SQL console.
 *
 * These live in `shared` (not `main/db`) because the renderer needs them too and
 * must not import from the main process. Deliberately engine-neutral — a second
 * engine (Redshift, Databricks) reuses this vocabulary unchanged.
 */

export interface ColumnMeta {
  name: string
  /** Engine type name, shown in the grid header and the column tree. */
  type: string
}

/**
 * A single cell, already flattened to a scalar by the driver. Engine objects
 * (Snowflake's timestamp wrapper, VARIANT values) are normalised before they
 * cross IPC, because structured clone strips methods and the renderer would
 * receive something it can't display.
 */
export type CellValue = string | number | boolean | null

/**
 * Rows are positional arrays rather than objects: roughly half the payload for a
 * wide result, and it preserves duplicate column names (`select 1 a, 2 a`), which
 * keying by name silently collapses.
 */
export interface QueryResult {
  columns: ColumnMeta[]
  rows: CellValue[][]
  /** Rows the server produced — may exceed rows.length when truncated. */
  rowCount: number
  elapsedMs: number
  truncated: boolean
  queryId?: string
}

export interface TableRef {
  catalog: string
  schema: string
  name: string
  /** TABLE | VIEW | MATERIALIZED VIEW — drives the tree icon. */
  kind: string
}

/** What the UI is told about a configured connection. Never includes key material. */
export interface ConnectionInfo {
  id: string
  engine: string
  label: string
  account: string
  role?: string
  warehouse?: string
}

/** Rows pulled into one result by default; the driver reports if it capped. */
export const DEFAULT_MAX_ROWS = 10_000

/**
 * A statement `flux-sql` wants to run that isn't read-only, awaiting the user's
 * answer. Crosses main → renderer, so it lives here rather than in main/db.
 */
export interface ApprovalAsk {
  id: string
  sessionId: string
  sql: string
  /** Drops or deletes data, as opposed to merely writing — a louder prompt. */
  destructive: boolean
}

/** A statement Claude ran through the bridge, for the console to display. */
export interface BridgeActivity {
  sessionId: string
  sql: string
  result?: QueryResult
  error?: string
  /** Role it actually ran as. */
  role?: string
}
