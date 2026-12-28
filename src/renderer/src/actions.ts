import { useDeck } from './store'

/** Open the folder picker and, if a folder is chosen, start a session there. */
export async function openNewSession(): Promise<void> {
  const folder = await window.api.dialog.pickFolder()
  if (folder) useDeck.getState().addSession(folder)
}

/**
 * ⌘J — instantly open a new Claude session (no dialog) rooted at the home-base
 * (the user's saved folder, else a built-in default validated by main to exist
 * on this machine — falling back to the home dir). For a different project, use
 * + New Session (folder picker).
 */
export async function newQuickSession(): Promise<void> {
  const { homeBase } = useDeck.getState()
  const cwd = homeBase ?? (await window.api.app.defaultHome())
  useDeck.getState().addSession(cwd)
}

/**
 * ⌘L — open the SQL console.
 *
 * It targets the column you last clicked in, so with several columns open the
 * console appears where you're working rather than always in the leftmost one.
 * With nothing open (or nothing focused) it falls back to the first visible
 * column, and if there are no sessions at all it starts one first — ⌘L should
 * always produce a console rather than silently doing nothing.
 */
export async function openSqlConsole(): Promise<void> {
  const { sessions, activeSessionId } = useDeck.getState()
  const visible = sessions.filter((s) => !s.minimized)
  const target =
    visible.find((s) => s.id === activeSessionId) ?? visible[0] ?? null

  if (target) {
    useDeck.getState().openSql(target.id)
    return
  }
  await newQuickSession()
  const created = useDeck.getState().sessions.at(-1)
  if (created) useDeck.getState().openSql(created.id)
}

/** Open the folder picker and save the chosen folder as the ⌘J home-base. */
export async function pickHomeBase(): Promise<void> {
  const folder = await window.api.dialog.pickFolder()
  if (folder) useDeck.getState().setHomeBase(folder)
}
