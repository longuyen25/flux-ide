import { create } from 'zustand'
import { persist, createJSONStorage } from 'zustand/middleware'
import { DEFAULT_THEME } from './themes'
import type { QueryResult } from '../../shared/db'

export interface OpenFile {
  path: string
  name: string
}

// idle = green (nothing happening), busy = red (processing),
// input = yellow (Claude wants manual input from you)
export type SessionStatus = 'idle' | 'busy' | 'input'

export interface Session {
  id: string
  // Stable UUID passed to `claude --session-id`, so the summarizer can read this
  // terminal's exact transcript (<project>/<uuid>.jsonl) instead of guessing the
  // newest file — which collides when several sessions share one repo.
  claudeSessionId?: string
  // Set when the column was opened by `flux-open`. The model sticks for resumes;
  // the prompt is cleared once the first spawn has been sent.
  launchModel?: string
  launchPrompt?: string
  cwd: string
  // The dir Claude was actually launched in — where its transcript lives. Unlike
  // `cwd` (which the explorer/cd-detection re-point freely), this NEVER changes
  // after creation, so relaunch/resume and the summarizer always look in the
  // right project dir. Claude runs `cd X` in throwaway subshells without ever
  // moving its process, so `cwd` drifting must not affect resume.
  launchCwd: string
  // Folders shown in the explorer, each as a collapsible root (VS Code
  // multi-root style). Independent of cwd (the terminal's launch dir). When
  // empty/undefined the explorer falls back to showing [cwd].
  folderRoots?: string[]
  name: string // basename of cwd (stable label)
  title: string // work summary emitted by the terminal (Claude Code sets this)
  branch: string
  explorerOpen: boolean
  openFiles: OpenFile[]
  activeFile: string | null // path of file shown in editor, null = terminal focused
  flexGrow?: number // column weight — columns fill the window in these ratios
  explorerWidth?: number // explorer sidebar width in px (draggable)
  status?: SessionStatus // live activity dot; transient (not persisted)
  // Stashed out of the deck into the minimized pane. The PTY keeps running in
  // main (surviving the column's unmount); restoring re-mounts + replays it.
  minimized?: boolean
  // SQL console tab. Kept per session (rather than app-wide) so the console sits
  // next to the Claude session that will be drafting into it, sharing its cwd.
  sql?: SqlTabState
  // The SQL console is a third tab kind alongside the terminal and file tabs.
  // `activeFile` alone can't express it, so this flag wins when set.
  sqlActive?: boolean
  // Claude's pending approval `ask` in this session (transient — see SqlRun).
  // Only ever holds an ask: completed background runs never touch the console
  // (see setSqlRun) — the console is your own workspace, not a feed of what
  // Claude is doing.
  sqlRun?: SqlRun
  // Show the terminal stacked under the SQL console, so you can talk to Claude
  // while looking at the results instead of switching tabs.
  sqlSplit?: boolean
  // Height in px of the console half when split. The terminal takes the rest.
  sqlPaneHeight?: number
}

/** Console height when the split is first turned on. */
export const DEFAULT_SQL_PANE_HEIGHT = 340

export interface SqlTabState {
  /** Connection id from ~/.snowflake/connections.toml; null until one is chosen. */
  connectionId: string | null
  /** Editor buffer. Persisted, so an in-progress query survives a restart. */
  sql: string
  /** Tree selection, so reopening the tab lands where you left off. */
  catalog?: string
  schema?: string
}

/**
 * The last statement Claude ran through `flux-sql` in this session, or one
 * waiting on approval.
 *
 * Transient — stripped from persistence like `status` is. It holds a full result
 * set, and localStorage is the wrong place for that; a stale approval prompt
 * restored after a restart would also be a lie, since the process that asked is
 * long gone.
 */
export interface SqlRun {
  sql: string
  result?: QueryResult
  error?: string
  role?: string
  /** Set while awaiting your answer; the id to reply to main with. */
  askId?: string
  /** Drops or deletes rather than merely writes — drives the louder prompt. */
  destructive?: boolean
  at: number
}

export const DEFAULT_EXPLORER_WIDTH = 160
export const MIN_EXPLORER_WIDTH = 90
export const MIN_COL_WIDTH = 60 // must match .column min-width in styles.css

interface DeckState {
  sessions: Session[]
  themeId: string
  homeBase: string | null // absolute path ⌘J opens at; null = built-in default
  minPaneCollapsed: boolean // minimized pane shrunk to a rail (gives the deck its width back)
  // Which column last had focus. ⌘L opens its SQL console; without this the
  // shortcut could only ever target the leftmost column.
  activeSessionId: string | null
  setActiveSession: (id: string) => void
  openSql: (id: string) => void
  closeSql: (id: string) => void
  setSqlText: (id: string, sql: string) => void
  setSqlConnection: (id: string, connectionId: string) => void
  setSqlScope: (id: string, catalog?: string, schema?: string) => void
  setSqlRun: (id: string, run: SqlRun) => void
  clearSqlRun: (id: string) => void
  toggleSqlSplit: (id: string) => void
  setSqlPaneHeight: (id: string, height: number) => void
  setTheme: (id: string) => void
  setHomeBase: (path: string) => void
  toggleMinPane: () => void
  addSession: (cwd: string, launch?: { model?: string; prompt?: string; title?: string }) => void
  clearLaunchPrompt: (id: string) => void
  removeSession: (id: string) => void
  moveSession: (dragId: string, targetId: string, place: 'before' | 'after') => void
  setBranch: (id: string, branch: string) => void
  setCwd: (id: string, cwd: string) => void
  addFolderRoot: (id: string, path: string) => void
  removeFolderRoot: (id: string, path: string) => void
  setTitle: (id: string, title: string) => void
  setStatus: (id: string, status: SessionStatus) => void
  setFlexPair: (leftId: string, leftGrow: number, rightId: string, rightGrow: number) => void
  equalizeColumns: () => void
  minimizeSession: (id: string) => void
  restoreSession: (id: string) => void
  setExplorerWidth: (id: string, width: number) => void
  toggleExplorer: (id: string) => void
  openFile: (id: string, file: OpenFile) => void
  closeFile: (id: string, filePath: string) => void
  focusTerminal: (id: string) => void
}

const basename = (p: string): string => p.replace(/\/+$/, '').split('/').pop() || p

let counter = 0
const nextId = (): string => `s${Date.now()}_${counter++}`

export const useDeck = create<DeckState>()(
  persist(
    (set) => ({
      sessions: [],
      themeId: DEFAULT_THEME,
      homeBase: null,
      minPaneCollapsed: false,
      activeSessionId: null,

      setActiveSession: (id) =>
        set((st) => (st.activeSessionId === id ? st : { activeSessionId: id })),

      // Opening the console never discards the terminal — it's a tab switch, and
      // the PTY keeps running behind it.
      openSql: (id) =>
        set((state) => ({
          sessions: state.sessions.map((s) =>
            s.id === id
              ? {
                  ...s,
                  sqlActive: true,
                  sql: s.sql ?? { connectionId: null, sql: '' }
                }
              : s
          )
        })),

      // Closing the console discards its buffer, the same way closing a file tab
      // drops it. The connection itself is shared and stays open in main.
      closeSql: (id) =>
        set((state) => ({
          sessions: state.sessions.map((s) =>
            s.id === id ? { ...s, sql: undefined, sqlActive: false } : s
          )
        })),

      setSqlText: (id, sql) =>
        set((state) => ({
          sessions: state.sessions.map((s) =>
            s.id === id ? { ...s, sql: { ...(s.sql ?? { connectionId: null }), sql } } : s
          )
        })),

      setSqlConnection: (id, connectionId) =>
        set((state) => ({
          sessions: state.sessions.map((s) =>
            s.id === id
              ? { ...s, sql: { ...(s.sql ?? { sql: '' }), connectionId } }
              : s
          )
        })),

      setSqlScope: (id, catalog, schema) =>
        set((state) => ({
          sessions: state.sessions.map((s) =>
            s.id === id
              ? { ...s, sql: { ...(s.sql ?? { connectionId: null, sql: '' }), catalog, schema } }
              : s
          )
        })),

      // The console is your own workspace, not a window onto what Claude is
      // doing in the background — a completed/errored run is a no-op here
      // (Claude gets its result over the bridge socket directly; the UI never
      // sees it). The ONE exception is an approval `ask`: it blocks Claude
      // until answered, so it forces the console open (and un-minimizes the
      // column) because there's no other way to reach the prompt. The ask's
      // own SQL renders in its banner, not the editor buffer.
      setSqlRun: (id, run) => {
        if (!run.askId) return
        set((state) => ({
          sessions: state.sessions.map((s) =>
            s.id === id
              ? {
                  ...s,
                  sqlRun: run,
                  sqlActive: true,
                  sql: s.sql ?? { connectionId: null, sql: '' },
                  minimized: false
                }
              : s
          )
        }))
      },

      clearSqlRun: (id) =>
        set((state) => ({
          sessions: state.sessions.map((s) => (s.id === id ? { ...s, sqlRun: undefined } : s))
        })),

      toggleSqlSplit: (id) =>
        set((state) => ({
          sessions: state.sessions.map((s) =>
            s.id === id
              ? {
                  ...s,
                  sqlSplit: !s.sqlSplit,
                  sqlPaneHeight: s.sqlPaneHeight ?? DEFAULT_SQL_PANE_HEIGHT
                }
              : s
          )
        })),

      setSqlPaneHeight: (id, height) =>
        set((state) => ({
          sessions: state.sessions.map((s) =>
            // Floors on both halves: the console needs room for the editor, and a
            // terminal squeezed to nothing would re-wrap Claude's output, which it
            // never redraws (see the v0.4.8 resize note).
            s.id === id ? { ...s, sqlPaneHeight: Math.max(160, Math.min(1400, height)) } : s
          )
        })),

      setTheme: (id) => set({ themeId: id }),

      setHomeBase: (path) => set({ homeBase: path }),

      toggleMinPane: () => set((st) => ({ minPaneCollapsed: !st.minPaneCollapsed })),

      addSession: (cwd, launch) =>
        set((state) => ({
          sessions: [
            ...state.sessions,
            {
              id: nextId(),
              claudeSessionId: crypto.randomUUID(),
              cwd,
              launchCwd: cwd,
              name: basename(cwd),
              title: launch?.title ?? '',
              launchModel: launch?.model,
              launchPrompt: launch?.prompt,
              branch: '',
              explorerOpen: true,
              openFiles: [],
              activeFile: null,
              flexGrow: 1
            }
          ]
        })),

      clearLaunchPrompt: (id) =>
        set((state) => ({
          sessions: state.sessions.map((s) => (s.id === id ? { ...s, launchPrompt: undefined } : s))
        })),

      removeSession: (id) =>
        set((state) => ({ sessions: state.sessions.filter((s) => s.id !== id) })),

      // Reorder columns by drag. React keys are stable (s.id), so the moved
      // column's DOM node is relocated rather than remounted — the terminal
      // never detaches.
      moveSession: (dragId, targetId, place) =>
        set((state) => {
          if (dragId === targetId) return state
          const dragged = state.sessions.find((s) => s.id === dragId)
          if (!dragged) return state
          const rest = state.sessions.filter((s) => s.id !== dragId)
          let tIdx = rest.findIndex((s) => s.id === targetId)
          if (tIdx === -1) return state
          if (place === 'after') tIdx += 1
          return { sessions: [...rest.slice(0, tIdx), dragged, ...rest.slice(tIdx)] }
        }),

      setBranch: (id, branch) =>
        set((state) => ({
          sessions: state.sessions.map((s) => (s.id === id ? { ...s, branch } : s))
        })),

      setCwd: (id, cwd) =>
        set((state) => ({
          sessions: state.sessions.map((s) =>
            s.id === id ? { ...s, cwd, name: basename(cwd) } : s
          )
        })),

      // The explorer's effective roots are folderRoots when non-empty, else the
      // single cwd — so adding the first extra folder must seed cwd alongside it.
      addFolderRoot: (id, path) =>
        set((state) => ({
          sessions: state.sessions.map((s) => {
            if (s.id !== id) return s
            const current = s.folderRoots?.length ? s.folderRoots : [s.cwd]
            if (current.includes(path)) return s
            return { ...s, folderRoots: [...current, path] }
          })
        })),

      removeFolderRoot: (id, path) =>
        set((state) => ({
          sessions: state.sessions.map((s) => {
            if (s.id !== id) return s
            const current = s.folderRoots?.length ? s.folderRoots : [s.cwd]
            return { ...s, folderRoots: current.filter((p) => p !== path) }
          })
        })),

      setTitle: (id, title) => {
        // Also hand it to main, which labels the underlying tmux session with it
        // so `flux` on a phone can tell three columns on the same repo apart.
        window.api.session.describe(id, title)
        set((state) => ({
          sessions: state.sessions.map((s) => (s.id === id ? { ...s, title } : s))
        }))
      },

      setStatus: (id, status) =>
        set((state) => ({
          sessions: state.sessions.map((s) => (s.id === id ? { ...s, status } : s))
        })),

      setFlexPair: (leftId, leftGrow, rightId, rightGrow) =>
        set((state) => ({
          sessions: state.sessions.map((s) =>
            s.id === leftId
              ? { ...s, flexGrow: leftGrow }
              : s.id === rightId
                ? { ...s, flexGrow: rightGrow }
                : s
          )
        })),

      // Reset all columns to equal width. Escape hatch when a column is squeezed
      // to min-width by another and its divider (which only trades with its
      // immediate neighbor) can no longer grow it.
      equalizeColumns: () =>
        set((state) => ({ sessions: state.sessions.map((s) => ({ ...s, flexGrow: 1 })) })),

      // Stash a session out of the deck (PTY keeps running) / bring it back.
      minimizeSession: (id) =>
        set((state) => ({
          sessions: state.sessions.map((s) => (s.id === id ? { ...s, minimized: true } : s))
        })),

      restoreSession: (id) =>
        set((state) => ({
          sessions: state.sessions.map((s) => (s.id === id ? { ...s, minimized: false } : s))
        })),

      setExplorerWidth: (id, width) =>
        set((state) => ({
          sessions: state.sessions.map((s) =>
            s.id === id ? { ...s, explorerWidth: Math.max(MIN_EXPLORER_WIDTH, width) } : s
          )
        })),

      toggleExplorer: (id) =>
        set((state) => ({
          sessions: state.sessions.map((s) =>
            s.id === id ? { ...s, explorerOpen: !s.explorerOpen } : s
          )
        })),

      openFile: (id, file) =>
        set((state) => ({
          sessions: state.sessions.map((s) => {
            if (s.id !== id) return s
            const exists = s.openFiles.some((f) => f.path === file.path)
            return {
              ...s,
              sqlActive: false, // opening a file switches away from the SQL console
              openFiles: exists ? s.openFiles : [...s.openFiles, file],
              activeFile: file.path
            }
          })
        })),

      closeFile: (id, filePath) =>
        set((state) => ({
          sessions: state.sessions.map((s) => {
            if (s.id !== id) return s
            const openFiles = s.openFiles.filter((f) => f.path !== filePath)
            const activeFile =
              s.activeFile === filePath
                ? openFiles.length
                  ? openFiles[openFiles.length - 1].path
                  : null
                : s.activeFile
            return { ...s, openFiles, activeFile }
          })
        })),

      focusTerminal: (id) =>
        set((state) => ({
          sessions: state.sessions.map((s) =>
            s.id === id ? { ...s, activeFile: null, sqlActive: false } : s
          )
        }))
    }),
    {
      name: 'flux-sessions',
      storage: createJSONStorage(() => localStorage),
      // Persist the session list + layout + theme; strip the live status dot and
      // Claude's last SQL run (a result set doesn't belong in localStorage, and a
      // restored approval prompt would have nothing left to approve).
      partialize: (state) => ({
        themeId: state.themeId,
        homeBase: state.homeBase,
        minPaneCollapsed: state.minPaneCollapsed,
        sessions: state.sessions.map(({ status, sqlRun, ...rest }) => rest)
      }),
      // Backfill a claudeSessionId for sessions saved before it existed. On the
      // next launch their PTYs are gone, so they respawn a fresh `claude` that
      // picks up the id — keeping per-session transcript mapping correct.
      merge: (persisted, current) => {
        const p = (persisted ?? {}) as Partial<DeckState>
        return {
          ...current,
          ...p,
          sessions: (p.sessions ?? current.sessions).map((s) => ({
            ...s,
            claudeSessionId: s.claudeSessionId ?? crypto.randomUUID(),
            // Backfill launchCwd for sessions saved before it existed (best guess
            // = current cwd; may be wrong if cwd already drifted, but new sessions
            // capture it correctly at creation).
            launchCwd: s.launchCwd ?? s.cwd,
            // Clear any persisted title so stale ones (folder names written by
            // the old OSC path, or pre-guard garbage) don't linger. The
            // summarizer repopulates it on the next busy→idle after claude boots.
            title: ''
          }))
        }
      }
    }
  )
)
