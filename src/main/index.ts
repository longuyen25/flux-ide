import {
  app,
  BrowserWindow,
  ipcMain,
  powerSaveBlocker,
  powerMonitor,
  dialog,
  Menu,
  nativeImage,
  shell,
  type MenuItemConstructorOptions
} from 'electron'
import path from 'node:path'
import os from 'node:os'
import fs from 'node:fs'

app.setName('Flux')
// Dev runs share the packaged app's userData (macOS paths are case-insensitive,
// so "flux" and "Flux" are one directory) — which means a dev window restores the
// real sessions and can spawn claude with the same --session-id as the running
// app, two processes fighting over one transcript. Point dev at its own profile.
if (process.env.FLUX_DEV_PROFILE) app.setPath('userData', process.env.FLUX_DEV_PROFILE)
import { PtyManager } from './pty'
import { currentBranch, watchBranch, closeWatchers } from './git'
import { listDir, readFile, writeFile, projectRoot } from './fsapi'
import { summarizeSession } from './summarizer'
import { ensureModel } from './model'
import { loadConnections, registry, type ConnectionConfig } from './db'
import {
  startBridge,
  writeShim,
  APPROVAL_TIMEOUT_MS,
  type ApprovalAsk,
  type BridgeActivity
} from './sqlbridge'
import { startLauncher } from './launcher'
import { writeCli } from './tmux'
import { IPC, type CreateSessionOpts } from '../shared/ipc'
import type { ConnectionInfo } from '../shared/db'

const ptys = new PtyManager()
let mainWindow: BrowserWindow | null = null
// Active keep-awake block, or null when the machine is free to sleep normally.
let blockerId: number | null = null

function createWindow(): void {
  mainWindow = new BrowserWindow({
    width: 1600,
    height: 1000,
    titleBarStyle: 'hiddenInset',
    // Transparent bg so the glass theme's vibrancy (toggled on via IPC) can show
    // through. Flat themes paint an opaque .app over it, so no desktop shows.
    visualEffectState: 'active',
    backgroundColor: '#00000000',
    webPreferences: {
      preload: path.join(__dirname, '../preload/index.js'),
      sandbox: false
    }
  })

  if (process.env.ELECTRON_RENDERER_URL) {
    mainWindow.loadURL(process.env.ELECTRON_RENDERER_URL)
  } else {
    mainWindow.loadFile(path.join(__dirname, '../renderer/index.html'))
  }

  // Open web links (terminal WebLinks addon, Monaco/anchor clicks) in the user's
  // real browser instead of spawning a bare in-app BrowserWindow.
  const openExternal = (url: string): boolean => {
    if (/^https?:\/\//i.test(url) || /^mailto:/i.test(url)) {
      shell.openExternal(url)
      return true
    }
    return false
  }
  // WebLinksAddon activates links via window.open → routed here.
  mainWindow.webContents.setWindowOpenHandler(({ url }) => {
    openExternal(url)
    return { action: 'deny' }
  })
  // A click that would navigate the app window itself (e.g. an <a href>) —
  // keep the app put and hand the URL to the OS. Allow the dev-server/app origin.
  const appOrigin = process.env.ELECTRON_RENDERER_URL
  mainWindow.webContents.on('will-navigate', (e, url) => {
    if (appOrigin && url.startsWith(appOrigin)) return
    if (openExternal(url)) e.preventDefault()
  })
}

function buildMenu(): void {
  const isMac = process.platform === 'darwin'
  const newSession = (): void => {
    const win = BrowserWindow.getFocusedWindow() ?? mainWindow
    win?.webContents.send(IPC.shortcut.newSession)
  }
  const newSql = (): void => {
    const win = BrowserWindow.getFocusedWindow() ?? mainWindow
    win?.webContents.send(IPC.shortcut.newSql)
  }

  // Menu accelerators fire regardless of DOM focus (xterm/Monaco swallow keys),
  // and the role-based menus restore copy/paste/reload/devtools.
  const template: MenuItemConstructorOptions[] = [
    ...(isMac ? [{ role: 'appMenu' as const }] : []),
    {
      label: 'Session',
      submenu: [
        { label: 'New Session', accelerator: 'CmdOrCtrl+J', click: newSession },
        { label: 'New SQL Console', accelerator: 'CmdOrCtrl+L', click: newSql },
        { type: 'separator' as const },
        { role: 'close' as const }
      ]
    },
    { role: 'editMenu' },
    { role: 'viewMenu' },
    { role: 'windowMenu' }
  ]
  Menu.setApplicationMenu(Menu.buildFromTemplate(template))
}

function registerIpc(): void {
  ipcMain.on(IPC.session.create, (e, opts: CreateSessionOpts) => {
    ptys.create(e.sender, opts)
  })
  ipcMain.on(IPC.session.write, (_e, id: string, data: string) => ptys.write(id, data))
  ipcMain.on(IPC.session.resize, (_e, id: string, cols: number, rows: number) =>
    ptys.resize(id, cols, rows)
  )
  ipcMain.on(IPC.session.kill, (_e, id: string) => ptys.kill(id))
  ipcMain.on(IPC.session.describe, (_e, id: string, label: string) => ptys.describe(id, label))

  ipcMain.handle(IPC.fs.list, (_e, dirPath: string) => listDir(dirPath))
  ipcMain.handle(IPC.fs.read, (_e, filePath: string) => readFile(filePath))
  ipcMain.handle(IPC.fs.write, (_e, filePath: string, content: string) =>
    writeFile(filePath, content)
  )
  ipcMain.handle(IPC.fs.projectRoot, (_e, dirPath: string) => projectRoot(dirPath))

  ipcMain.handle(IPC.git.branch, (_e, root: string) => currentBranch(root))
  ipcMain.on(IPC.git.watch, (e, root: string) => watchBranch(e.sender, root))

  ipcMain.handle(IPC.dialog.pickFolder, async () => {
    const res = await dialog.showOpenDialog({ properties: ['openDirectory'] })
    return res.canceled ? null : res.filePaths[0]
  })

  ipcMain.handle(IPC.app.home, () => os.homedir())
  // ⌘/Ctrl+J default cwd until the user picks one from the toolbar.
  ipcMain.handle(IPC.app.defaultHome, () => os.homedir())

  // Local-model session summary (best-effort; returns null if unavailable).
  ipcMain.handle(IPC.summary.request, (_e, cwd: string, sessionId?: string) =>
    summarizeSession(cwd, sessionId)
  )

  // Native macOS vibrancy is only turned on for the (heavy) glass theme.
  ipcMain.on(IPC.theme.setGlass, (_e, enabled: boolean) => {
    if (!mainWindow) return
    mainWindow.setVibrancy(enabled ? 'under-window' : null)
  })

  // Keep-awake. 'prevent-app-suspension' stops the machine idling into sleep
  // while still letting the display go dark, which is the right trade for a
  // laptop left running agents on a desk. It is NOT a promise: closing the lid
  // still sleeps, battery still sleeps, and a managed-device sleep policy still
  // wins — so the UI says "while plugged in" rather than claiming more.
  ipcMain.handle(IPC.power.keepAwake, (_e, on: boolean) => {
    if (on) {
      if (blockerId === null) blockerId = powerSaveBlocker.start('prevent-app-suspension')
    } else if (blockerId !== null) {
      powerSaveBlocker.stop(blockerId)
      blockerId = null
    }
    return blockerId !== null
  })
  ipcMain.handle(IPC.power.isAwake, () => blockerId !== null)

  // Battery state drives the renderer's calm mode (decorative animation off).
  ipcMain.handle(IPC.power.onBattery, () => powerMonitor.isOnBatteryPower())
  const sendBattery = (on: boolean) => (): void =>
    mainWindow?.webContents.send(IPC.power.batteryChanged, on)
  powerMonitor.on('on-battery', sendBattery(true))
  powerMonitor.on('on-ac', sendBattery(false))

  registerDbIpc()
}

/**
 * SQL console. Connections are keyed by id and shared across tabs (connecting
 * costs ~350ms), so `use role`/`use warehouse` apply to every tab on that
 * connection — the same way a DataGrip data source behaves.
 */
function registerDbIpc(): void {
  const info = (c: ConnectionConfig): ConnectionInfo => ({
    id: c.id,
    engine: c.engine,
    label: c.label,
    account: c.account,
    role: c.role,
    warehouse: c.warehouse
  })

  ipcMain.handle(IPC.db.connections, () => loadConnections().map(info))

  ipcMain.handle(IPC.db.connect, async (_e, id: string) => {
    const who = await registry.run(id, (db) => db.identity())
    const cfg = loadConnections().find((c) => c.id === id)
    if (!cfg) throw new Error(`Unknown connection: ${id}`)
    // Report the identity the SERVER confirms, not what we asked for — a role we
    // can't actually assume would otherwise show as active in the header.
    return { ...info(cfg), role: who.role, warehouse: who.warehouse, account: who.account }
  })

  ipcMain.handle(IPC.db.disconnect, (_e, id: string) => registry.disconnect(id))

  ipcMain.handle(IPC.db.catalogs, async (_e, id: string) =>
    registry.run(id, (db) => db.listCatalogs())
  )
  ipcMain.handle(IPC.db.schemas, async (_e, id: string, catalog: string) =>
    registry.run(id, (db) => db.listSchemas(catalog))
  )
  ipcMain.handle(IPC.db.tables, async (_e, id: string, catalog: string, schema: string) =>
    registry.run(id, (db) => db.listTables(catalog, schema))
  )
  ipcMain.handle(
    IPC.db.columns,
    async (_e, id: string, catalog: string, schema: string, table: string) =>
      registry.run(id, (db) => db.listColumns(catalog, schema, table))
  )

  ipcMain.handle(IPC.db.roles, async (_e, id: string) => registry.run(id, (db) => db.listRoles()))
  ipcMain.handle(IPC.db.warehouses, async (_e, id: string) =>
    registry.run(id, (db) => db.listWarehouses())
  )
  ipcMain.handle(IPC.db.useRole, async (_e, id: string, role: string) =>
    registry.run(id, (db) => db.useRole(role))
  )
  ipcMain.handle(IPC.db.useWarehouse, async (_e, id: string, warehouse: string) =>
    registry.run(id, (db) => db.useWarehouse(warehouse))
  )

  ipcMain.handle(
    IPC.db.query,
    async (_e, id: string, sql: string, opts?: { maxRows?: number; requestId?: string }) =>
      registry.run(id, (db) => db.query(sql, opts))
  )
  ipcMain.handle(IPC.db.cancel, async (_e, id: string, requestId: string) =>
    registry.run(id, (db) => db.cancel(requestId))
  )

  // Which connection each session's console is on. `flux-sql` needs this so a
  // Claude-run statement uses the same role/warehouse the Run button would.
  ipcMain.on(IPC.db.bindSession, (_e, sessionId: string, connectionId: string | null) => {
    if (connectionId) sessionConnections.set(sessionId, connectionId)
    else sessionConnections.delete(sessionId)
  })

  registerBridge()
}

/** sessionId → connectionId, published by each open SQL console. */
const sessionConnections = new Map<string, string>()

/** Pending approval asks, keyed by ask id, resolved when the renderer answers. */
const pendingApprovals = new Map<string, (ok: boolean) => void>()

function registerBridge(): void {
  ipcMain.on(IPC.sqlbridge.decide, (_e, id: string, ok: boolean) => {
    const resolve = pendingApprovals.get(id)
    if (!resolve) return // already timed out, or a duplicate click
    pendingApprovals.delete(id)
    resolve(ok)
  })

  writeShim()
  // `flux-open`: another app opens a new column.
  startLauncher((req) => {
    if (!mainWindow || mainWindow.isDestroyed()) return
    if (mainWindow.isMinimized()) mainWindow.restore()
    mainWindow.show()
    app.focus({ steal: true })
    mainWindow.webContents.send(IPC.launcher.open, req)
  })
  // The `flux` command for reaching these sessions from another device.
  writeCli()
  startBridge({
    connectionFor: (sessionId) => sessionConnections.get(sessionId) ?? null,

    announce: (activity: BridgeActivity) => {
      if (!mainWindow?.isDestroyed()) mainWindow?.webContents.send(IPC.sqlbridge.activity, activity)
    },

    // Deliberately fails CLOSED: with no window to ask, or no answer in time, the
    // statement does not run. A write that proceeds because nobody was watching
    // is exactly the outcome the gate exists to prevent.
    approve: (ask: ApprovalAsk) =>
      new Promise<boolean>((resolve) => {
        if (!mainWindow || mainWindow.isDestroyed()) return resolve(false)
        let settled = false
        const once = (ok: boolean): void => {
          if (settled) return
          settled = true
          clearTimeout(timer)
          pendingApprovals.delete(ask.id)
          resolve(ok)
        }
        const timer = setTimeout(() => once(false), APPROVAL_TIMEOUT_MS)
        pendingApprovals.set(ask.id, once)
        mainWindow.webContents.send(IPC.sqlbridge.ask, ask)
      })
  })
}

app.whenReady().then(() => {
  // Override the default Electron dock icon (dev). Packaged builds use build/icon.icns.
  if (process.platform === 'darwin' && app.dock) {
    const iconPath = path.join(app.getAppPath(), 'build', 'icon.png')
    const img = nativeImage.createFromPath(iconPath)
    if (!img.isEmpty()) app.dock.setIcon(img)
  }
  registerIpc()
  buildMenu()
  createWindow()
  // Fetch the summary model on first launch (it's not bundled — keeps the app
  // ~150 MB instead of ~920 MB). Background; summaries fall back until it lands.
  void ensureModel((status) => {
    if (!mainWindow?.isDestroyed()) mainWindow?.webContents.send(IPC.model.status, status)
  })
  if (process.env.FLUX_DB_SMOKE) void dbSmoke()
  // Drive ⌘L from main so the console can be exercised without a real keypress.
  if (process.env.FLUX_SQL_SMOKE) {
    setTimeout(() => mainWindow?.webContents.send(IPC.shortcut.newSql), 3000)
  }
  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow()
  })
})

async function dbSmoke(): Promise<void> {
  const log = (s: string): void => console.error(`[db-smoke] ${s}`)
  try {
    const conns = loadConnections()
    log(`connections: ${conns.map((c) => c.id).join(',') || '(none)'}`)
    const db = await registry.get(conns[0].id)
    log(`identity: ${JSON.stringify(await db.identity())}`)
    const cats = await db.listCatalogs()
    log(`catalogs: ${cats.length}`)
    const r = await db.query('select 1 x, current_timestamp() t')
    log(`query ok: cols=${r.columns.map((c) => c.name).join(',')} row=${JSON.stringify(r.rows[0])}`)
    log('PASS — snowflake-sdk works inside Electron main')
  } catch (e) {
    log(`FAIL: ${(e as Error).message}`)
  }
}

app.on('window-all-closed', () => {
  ptys.killAll()
  closeWatchers()
  if (process.platform !== 'darwin') app.quit()
})

app.on('before-quit', () => {
  ptys.killAll()
  closeWatchers()
  // Close Snowflake sessions politely rather than leaving them to time out
  // server-side. Fire-and-forget: quit shouldn't block on a network round-trip.
  void registry.closeAll()
})
