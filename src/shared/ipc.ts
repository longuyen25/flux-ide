// Shared IPC contract between main and renderer.

export const IPC = {
  session: {
    create: 'session:create',
    write: 'session:write',
    resize: 'session:resize',
    kill: 'session:kill',
    /** Renderer → main: what this session is working on, for the phone list. */
    describe: 'session:describe',
    data: (id: string) => `session:data:${id}`,
    exit: (id: string) => `session:exit:${id}`
  },
  fs: {
    list: 'fs:list',
    read: 'fs:read',
    write: 'fs:write',
    projectRoot: 'fs:projectRoot'
  },
  git: {
    branch: 'git:branch',
    changed: (root: string) => `git:changed:${root}`,
    watch: 'git:watch'
  },
  dialog: {
    pickFolder: 'dialog:pickFolder'
  },
  app: {
    home: 'app:home',
    defaultHome: 'app:defaultHome'
  },
  shortcut: {
    newSession: 'shortcut:newSession',
    newSql: 'shortcut:newSql'
  },
  theme: {
    setGlass: 'theme:setGlass'
  },
  /** Stop the machine sleeping while sessions are working unattended. */
  power: {
    keepAwake: 'power:keepAwake',
    isAwake: 'power:isAwake',
    /** Renderer → main: is the laptop running on battery right now? */
    onBattery: 'power:onBattery',
    /** Main → renderer: the laptop was plugged in or unplugged. */
    batteryChanged: 'power:batteryChanged'
  },
  summary: {
    request: 'summary:request'
  },
  /** Main → renderer: `flux-open` asked for a new column. */
  launcher: {
    open: 'launcher:open'
  },
  model: {
    status: 'model:status'
  },
  db: {
    connections: 'db:connections',
    connect: 'db:connect',
    disconnect: 'db:disconnect',
    catalogs: 'db:catalogs',
    schemas: 'db:schemas',
    tables: 'db:tables',
    columns: 'db:columns',
    roles: 'db:roles',
    warehouses: 'db:warehouses',
    useRole: 'db:useRole',
    useWarehouse: 'db:useWarehouse',
    query: 'db:query',
    cancel: 'db:cancel',
    /** Tell main which connection a session's console is on, for `flux-sql`. */
    bindSession: 'db:bindSession'
  },
  /** The `flux-sql` bridge: Claude runs SQL, the console shows it. */
  sqlbridge: {
    /** main → renderer: this statement writes; ask before running it. */
    ask: 'sqlbridge:ask',
    /** renderer → main: the answer to an `ask`. */
    decide: 'sqlbridge:decide',
    /** main → renderer: a statement ran (or failed); display it. */
    activity: 'sqlbridge:activity'
  }
} as const

/** Progress of the one-time first-launch download of the tab-summary model. */
export type ModelStatus =
  | { state: 'idle' }
  | { state: 'downloading'; received: number; total: number }
  | { state: 'ready' }
  | { state: 'error'; message: string }

export interface CreateSessionOpts {
  id: string
  cwd: string
  shell?: string
  cols?: number
  rows?: number
  bootCommand?: string // generic command to run once, on initial spawn
  // When set, main boots Claude for this session: it checks whether a transcript
  // exists for this id under cwd and launches `--resume <id>` (restoring context)
  // or `--session-id <id>` (fresh) accordingly.
  claudeSessionId?: string
  // Optional Claude model for this session (`--model`), kept across resumes.
  model?: string
  // Optional first prompt. Sent only on a FRESH launch, never on a resume — the
  // renderer also clears it after the first spawn so it can't fire twice.
  prompt?: string
}

/** A `flux-open` request: open a new column running Claude. */
export interface LaunchRequest {
  cwd: string
  model?: string
  prompt?: string
  title?: string
}

export interface DirEntry {
  name: string
  path: string
  isDir: boolean
}
