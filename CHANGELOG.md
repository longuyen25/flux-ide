# Release Notes

All notable changes to Flux are documented here. Versions follow the app's
`package.json` version.

## v0.5.0 — Snowflake SQL console, and Claude can use it

### New
- **A SQL console in every column (⌘L).** A third tab kind beside the terminal and
  file tabs: lazy database tree → SQL editor → results grid. Connections come from
  `~/.snowflake/connections.toml` (key-pair profiles only), using
  the role and warehouse each profile names. Role and warehouse
  are switchable from the header and reported back as the *server* confirms them,
  not as requested. ⌘↵ runs the statement at the cursor, ⇧⌘↵ the whole buffer, and
  a slow query can be cancelled. One connection is shared by every tab pointed at
  it, so a role switch behaves like a DataGrip data source.
- **`flux-sql` — the Claude session can query the console's connection.** Each
  session gets `flux-sql "<sql>"` on its PATH; it runs on that column's connection
  and prints aligned rows back. Every query Claude runs
  also appears in the console, so nothing happens off-screen.
- **The terminal can sit under the console.** `◫ Terminal` in the console header
  stacks the Claude session below the results, so you can ask for a query and read
  it in one place instead of switching tabs. Drag the divider to rebalance. The
  terminal is repositioned with CSS `order`, never reparented — moving it in the
  tree would unmount it, disposing the xterm and forcing a scrollback replay.
- **Deletions stop for approval.** A statement that could delete existing data
  raises a prompt in the console showing exactly what would run; other statements
  run immediately. The prompt fails closed: no window, or no answer
  within five minutes, declines. A pending prompt un-minimizes its column, since
  it blocks the session until answered.

## v0.4.8 — Collapsible minimized pane & a terminal resize fix

### New
- **The minimized pane collapses.** Click the » in its header to shrink it to a
  thin rail and give the deck back its 230px; click the rail to bring it back.
  The choice persists. If a parked session is waiting on you, the rail keeps
  flashing — collapsing it can't hide a blocked session.

### Fixed
- **Resizing the window left terminals rendering at the wrong width.** The
  terminal host was a flex item without `min-width: 0`, so its minimum width was
  xterm's own canvas width. That made the host size depend on the terminal size,
  which is derived *from* the host size — shrinking the window ratcheted the
  column count down one per frame (measured: 236 → 137 and still falling) and
  fired a SIGWINCH at Claude on every step. Claude hard-wraps each repaint, so
  the output ended up a jumble of widths that can never re-wrap. One window
  resize now produces exactly one terminal resize (measured: 203 → 5).

## v0.4.3–v0.4.7 — Attention flash

### New
- **Sessions flash for attention** when one needs input.

### Changed
- Resumed sessions are no longer auto-`/compact`ed.

## v0.4.0–v0.4.2 — Minimize, reliable resume, cleanup

### New
- **Minimize a session** — a `–` in the column header stashes it into a right-side
  pane while it keeps running; click it there to restore (the terminal reattaches
  with its scrollback). The pane only appears when something's minimized.

### Fixed
- **Resume works after a reboot** — each session now pins the directory Claude was
  launched in, so cd-detection re-pointing the explorer can no longer send resume
  looking in the wrong place and starting fresh.

### Removed
- The docked compose box.

## v0.3.1–v0.3.4 — Tab titles & launch robustness

### Fixed
- **Tab titles are reliable** — Claude's folder-name terminal title no longer
  hijacks the tab; the local-model summary drives it, with a first-user-message
  fallback and a guard so degenerate model output never shows.
- **No more instant "session ended"** when a session's folder doesn't exist on
  this machine — it falls back to your home directory, and ⌘/Ctrl+J validates its
  default.
- **Terminal links open in your browser** again.
- **Transcript saving stays on** — Flux strips inherited Claude Code session
  markers so every terminal is a clean top-level session (this also keeps tab
  summaries and resume working).

### New
- **Double-click a column divider** to reset all columns to equal width.

## v0.3.0 — Context restore, column reorder, blended input

### New
- **Restore conversation context after a logout/quit** — when the machine logs
  you out and kills the terminals, a restored session now reloads its prior
  Claude conversation instead of starting blank. Flux relaunches Claude with
  `--resume` for that session (falling back to a fresh session if it has no
  saved transcript), then runs `/compact` once it settles to keep the reloaded
  context lean.
- **Reorder columns by dragging** — grab the `⠿` grip in a column header and drop
  it among the others; a drop indicator shows where it will land. The terminal
  keeps running through the move.
- **Blended compose input** — the compose box now reads as the terminal's own
  bottom prompt line (borderless, matched background, `›` prompt glyph) instead
  of a separate boxed field. Same editing, `↵` send / `⇧↵` newline.
- **Links open in your browser** — clicking a URL in a terminal or editor opens
  your default browser instead of a bare in-app window.

### Changed
- **Columns collapse much smaller** — the minimum column width dropped from 340px
  to 60px, and a column's header progressively hides its labels, then its tool
  buttons, as it narrows — so a pane can be squeezed down to a sliver.
- **Summary model downloads on first launch instead of being bundled** — the
  installer is now ~150 MB (was ~920 MB). On first run Flux fetches the ~770 MB
  model once into your app-data dir (survives updates), showing a progress pill
  in the toolbar; summaries fall back to the terminal title until it's ready.

## v0.2.0 — Compose box, multi-root explorer, faster startup

### New
- **Compose box** under each terminal — a real text field with full editing
  (highlight, select-and-delete, undo) that the terminal itself can't offer.
  `↵` sends, `⇧↵` inserts a newline; multi-line prompts are delivered as one
  block (bracketed paste). Toggle it per column from the header (`⌨`).
- **Multi-root explorer** — one explorer pane can now show several folders at
  once, each a collapsible group, with add (`＋`) / remove (`✕`) controls. Useful
  when a project spans more than one location.
- **Terminal text selection & copy** — hold **⌥ (Option)** and drag to select
  text even while a full-screen TUI is capturing the mouse; the selection is
  copied to the clipboard automatically.
- **Editable ⌘J home-base** — the folder `⌘J` opens in is now a toolbar setting
  (click `⌘J → <folder>`), not a hardcoded path.

### Performance
- **~85% smaller startup bundle** — the Monaco editor (~6.4 MB) now loads only
  when you first open a file, cutting the initial renderer bundle from ~7.5 MB
  to ~1.1 MB for a faster launch and lower idle memory.
- **Batched terminal output** — PTY output is coalesced (one write per frame per
  session) so many sessions repainting at once stay smooth.

### Fixed
- **Tab summaries no longer collide** — sessions sharing one repo used to show
  the same (wrong) intent summary because Flux guessed the newest transcript.
  Each session now launches with its own `--session-id` and reads its own
  transcript.

### Developer
- `npm run reinstall` — rebuild and replace the installed `/Applications/Flux.app`
  in one step.

## v0.1.0 — Initial release

The first working build of Flux: a desktop IDE for running multiple Claude Code
sessions in parallel, each in its own column.

### Layout
- Side-by-side session columns that flex to fill the window, split evenly by default.
- Draggable dividers between columns that redistribute width while always filling
  the window (340px minimum per column, then horizontal scroll).
- Columns re-flow automatically as sessions are opened and closed.

### Sessions
- Per-session **file explorer** (lazy tree) with click-the-title to re-point it at any folder.
- Per-session **git branch badge**, live on checkout.
- **Persistent terminals** — PTYs live in the main process and survive window/hot
  reloads; scrollback is replayed on reattach, and sessions revive on app restart.
- **Embedded Monaco editor** in tabs, with `⌘S` save and a dirty-state indicator.
- **Status dot** per session: idle (green) / working (red) / needs input (yellow),
  with mouse-motion repaints filtered out so hovering doesn't flicker it.
- Working-directory tracking: the explorer follows the terminal into the project
  Claude `cd`s into (best-effort), with the folder picker as a reliable override.

### Claude integration
- Every new terminal auto-launches `claude`.
- A Flux-scoped `--settings` payload (not your global config) enables the terminal
  bell that drives the "needs input" dot and auto-approves `cd`/`git`/`dbt` and
  read-only tools so resuming work doesn't stop to confirm.
- Sessions launch *inside* their project directory to avoid Claude Code's
  "cd before git" safety prompt.

### Tab intent summaries (local model)
- Each tab shows a synthesized description of the session's overall intent.
- Generated **entirely locally** by a bundled **Llama 3.2 1B (Q4_K_M)** model via
  `node-llama-cpp` — no API, no key, no quota, offline, private.
- Loaded on demand and disposed after each summary; throttled to ~once per 90s.

### Appearance
- Themes: Tokyo Night (default), Catppuccin Mocha, Nord, Gruvbox, GitHub Light,
  and an optional macOS Glass (vibrancy) theme; selection persists.
- Custom Flux app icon and name.

### Shortcuts
- `⌘J` — instant new session in the home-base repo.
- `+ New Session` — folder picker to start in any project.

### Packaging
- Standalone macOS (Apple Silicon) app via electron-builder; the summary model is
  bundled as an app resource and auto-downloaded at build time (`predist`).

### Known limitations
- macOS / Apple Silicon (arm64) only; unsigned build (Gatekeeper prompt on first open).
- A full app quit revives columns but restarts each shell process (scrollback lost).
- The yellow "needs input" dot depends on Claude Code's terminal bell.
