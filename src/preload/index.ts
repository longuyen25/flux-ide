import { contextBridge, ipcRenderer } from 'electron'
import { IPC, type CreateSessionOpts, type LaunchRequest, type DirEntry, type ModelStatus } from '../shared/ipc'
import type {
  ApprovalAsk,
  BridgeActivity,
  ColumnMeta,
  ConnectionInfo,
  QueryResult,
  TableRef
} from '../shared/db'

/**
 * `invoke` for the SQL console, with Electron's wrapper stripped off failures.
 *
 * ipcRenderer.invoke prefixes every rejection with
 * "Error invoking remote method 'db:query': OperationFailedError: ", which ends
 * up in front of the Snowflake message in the console's status bar. The database
 * error is the whole point of that line; the transport it arrived over is noise.
 */
async function dbInvoke<T>(channel: string, ...args: unknown[]): Promise<T> {
  try {
    return (await ipcRenderer.invoke(channel, ...args)) as T
  } catch (e) {
    const raw = e instanceof Error ? e.message : String(e)
    throw new Error(
      raw
        .replace(/^Error invoking remote method '[^']*':\s*/, '')
        .replace(/^\w*Error:\s*/, '')
        .trim() || raw
    )
  }
}

const api = {
  session: {
    create(opts: CreateSessionOpts): void {
      ipcRenderer.send(IPC.session.create, opts)
    },
    write(id: string, data: string): void {
      ipcRenderer.send(IPC.session.write, id, data)
    },
    resize(id: string, cols: number, rows: number): void {
      ipcRenderer.send(IPC.session.resize, id, cols, rows)
    },
    kill(id: string): void {
      ipcRenderer.send(IPC.session.kill, id)
    },
    describe(id: string, label: string): void {
      ipcRenderer.send(IPC.session.describe, id, label)
    },
    onData(id: string, cb: (data: string) => void): () => void {
      const ch = IPC.session.data(id)
      const listener = (_e: unknown, data: string) => cb(data)
      ipcRenderer.on(ch, listener)
      return () => ipcRenderer.removeListener(ch, listener)
    },
    onExit(id: string, cb: (code: number) => void): () => void {
      const ch = IPC.session.exit(id)
      const listener = (_e: unknown, code: number) => cb(code)
      ipcRenderer.on(ch, listener)
      return () => ipcRenderer.removeListener(ch, listener)
    }
  },
  fs: {
    list: (dirPath: string): Promise<DirEntry[]> => ipcRenderer.invoke(IPC.fs.list, dirPath),
    read: (filePath: string): Promise<string> => ipcRenderer.invoke(IPC.fs.read, filePath),
    write: (filePath: string, content: string): Promise<void> =>
      ipcRenderer.invoke(IPC.fs.write, filePath, content),
    projectRoot: (dirPath: string): Promise<string | null> =>
      ipcRenderer.invoke(IPC.fs.projectRoot, dirPath)
  },
  git: {
    branch: (root: string): Promise<string> => ipcRenderer.invoke(IPC.git.branch, root),
    watch(root: string, cb: (branch: string) => void): () => void {
      ipcRenderer.send(IPC.git.watch, root)
      const ch = IPC.git.changed(root)
      const listener = (_e: unknown, branch: string) => cb(branch)
      ipcRenderer.on(ch, listener)
      return () => ipcRenderer.removeListener(ch, listener)
    }
  },
  dialog: {
    pickFolder: (): Promise<string | null> => ipcRenderer.invoke(IPC.dialog.pickFolder)
  },
  app: {
    home: (): Promise<string> => ipcRenderer.invoke(IPC.app.home),
    defaultHome: (): Promise<string> => ipcRenderer.invoke(IPC.app.defaultHome)
  },
  power: {
    /** Returns what the block actually ended up as, not what was asked for. */
    keepAwake: (on: boolean): Promise<boolean> => ipcRenderer.invoke(IPC.power.keepAwake, on),
    isAwake: (): Promise<boolean> => ipcRenderer.invoke(IPC.power.isAwake),
    onBattery: (): Promise<boolean> => ipcRenderer.invoke(IPC.power.onBattery),
    onBatteryChanged(cb: (onBattery: boolean) => void): () => void {
      const listener = (_e: unknown, on: boolean): void => cb(on)
      ipcRenderer.on(IPC.power.batteryChanged, listener)
      return () => ipcRenderer.removeListener(IPC.power.batteryChanged, listener)
    }
  },
  shortcuts: {
    onNewSession(cb: () => void): () => void {
      const listener = (): void => cb()
      ipcRenderer.on(IPC.shortcut.newSession, listener)
      return () => ipcRenderer.removeListener(IPC.shortcut.newSession, listener)
    },
    onNewSql(cb: () => void): () => void {
      const listener = (): void => cb()
      ipcRenderer.on(IPC.shortcut.newSql, listener)
      return () => ipcRenderer.removeListener(IPC.shortcut.newSql, listener)
    }
  },
  db: {
    connections: (): Promise<ConnectionInfo[]> => dbInvoke(IPC.db.connections),
    connect: (id: string): Promise<ConnectionInfo> => dbInvoke(IPC.db.connect, id),
    disconnect: (id: string): Promise<void> => dbInvoke(IPC.db.disconnect, id),
    catalogs: (id: string): Promise<string[]> => dbInvoke(IPC.db.catalogs, id),
    schemas: (id: string, catalog: string): Promise<string[]> =>
      dbInvoke(IPC.db.schemas, id, catalog),
    tables: (id: string, catalog: string, schema: string): Promise<TableRef[]> =>
      dbInvoke(IPC.db.tables, id, catalog, schema),
    columns: (id: string, catalog: string, schema: string, table: string): Promise<ColumnMeta[]> =>
      dbInvoke(IPC.db.columns, id, catalog, schema, table),
    roles: (id: string): Promise<string[]> => dbInvoke(IPC.db.roles, id),
    warehouses: (id: string): Promise<string[]> => dbInvoke(IPC.db.warehouses, id),
    useRole: (id: string, role: string): Promise<void> =>
      dbInvoke(IPC.db.useRole, id, role),
    useWarehouse: (id: string, warehouse: string): Promise<void> =>
      dbInvoke(IPC.db.useWarehouse, id, warehouse),
    query: (
      id: string,
      sql: string,
      opts?: { maxRows?: number; requestId?: string }
    ): Promise<QueryResult> => dbInvoke(IPC.db.query, id, sql, opts),
    cancel: (id: string, requestId: string): Promise<void> =>
      dbInvoke(IPC.db.cancel, id, requestId),
    bindSession: (sessionId: string, connectionId: string | null): void =>
      ipcRenderer.send(IPC.db.bindSession, sessionId, connectionId)
  },
  sqlbridge: {
    /** A write from `flux-sql` needs approval. Answer with decide(). */
    onAsk(cb: (ask: ApprovalAsk) => void): () => void {
      const listener = (_e: unknown, ask: ApprovalAsk): void => cb(ask)
      ipcRenderer.on(IPC.sqlbridge.ask, listener)
      return () => ipcRenderer.removeListener(IPC.sqlbridge.ask, listener)
    },
    decide: (id: string, ok: boolean): void => ipcRenderer.send(IPC.sqlbridge.decide, id, ok),
    /** A statement Claude ran (or failed to run), to show in the console. */
    onActivity(cb: (a: BridgeActivity) => void): () => void {
      const listener = (_e: unknown, a: BridgeActivity): void => cb(a)
      ipcRenderer.on(IPC.sqlbridge.activity, listener)
      return () => ipcRenderer.removeListener(IPC.sqlbridge.activity, listener)
    }
  },
  theme: {
    setGlass: (enabled: boolean): void => ipcRenderer.send(IPC.theme.setGlass, enabled)
  },
  launcher: {
    /** `flux-open` asked for a new column. */
    onOpen(cb: (req: LaunchRequest) => void): () => void {
      const listener = (_e: unknown, req: LaunchRequest): void => cb(req)
      ipcRenderer.on(IPC.launcher.open, listener)
      return () => ipcRenderer.removeListener(IPC.launcher.open, listener)
    }
  },
  summary: {
    request: (cwd: string, sessionId?: string): Promise<string | null> =>
      ipcRenderer.invoke(IPC.summary.request, cwd, sessionId)
  },
  model: {
    onStatus(cb: (s: ModelStatus) => void): () => void {
      const listener = (_e: unknown, s: ModelStatus): void => cb(s)
      ipcRenderer.on(IPC.model.status, listener)
      return () => ipcRenderer.removeListener(IPC.model.status, listener)
    }
  }
}

contextBridge.exposeInMainWorld('api', api)

export type DeckApi = typeof api
