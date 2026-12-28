/**
 * Engine-agnostic database contract (main-process side).
 *
 * The wire types (ColumnMeta, QueryResult, TableRef, CellValue) live in
 * `src/shared/db.ts` because the renderer needs them too; this file adds the
 * pieces that never leave main — connection config including key material, and
 * the `Driver` interface itself.
 *
 * Everything above this layer speaks only these types, so adding Redshift or
 * Databricks later is a new file implementing `Driver`, not a rewrite. That's why
 * the metadata calls use generic "catalog / schema / table" rather than any one
 * engine's vocabulary.
 */
import type { ColumnMeta, QueryResult, TableRef } from '../../shared/db'

export type { CellValue, ColumnMeta, QueryResult, TableRef } from '../../shared/db'

/** What a driver needs to open a connection. Stays in main — holds a key path. */
export interface ConnectionConfig {
  id: string
  engine: 'snowflake'
  label: string
  account: string
  username: string
  /** Path to an unencrypted PKCS#8 key. Key-pair auth only — no password prompts. */
  privateKeyFile: string
  role?: string
  warehouse?: string
}

export interface Driver {
  readonly engine: string
  connect(): Promise<void>
  close(): Promise<void>
  /** Identity as the server sees it — used to confirm the role actually took. */
  identity(): Promise<{ role: string; warehouse: string; account: string }>

  listCatalogs(): Promise<string[]>
  listSchemas(catalog: string): Promise<string[]>
  listTables(catalog: string, schema: string): Promise<TableRef[]>
  listColumns(catalog: string, schema: string, table: string): Promise<ColumnMeta[]>

  /** Roles/warehouses this connection may switch to, for the header pickers. */
  listRoles(): Promise<string[]>
  listWarehouses(): Promise<string[]>
  useRole(role: string): Promise<void>
  useWarehouse(warehouse: string): Promise<void>
  /**
   * The role this connection is on right now, tracked locally as `use role`
   * succeeds. Free to read, unlike identity(), which costs a round-trip — used
   * where we only need it to label output.
   */
  currentRole(): string

  query(sql: string, opts?: { maxRows?: number; requestId?: string }): Promise<QueryResult>
  /** Best-effort cancel of an in-flight query started with this requestId. */
  cancel(requestId: string): Promise<void>
}
