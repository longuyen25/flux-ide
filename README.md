# Flux

**Run many Claude Code sessions in parallel — side by side, each in its own column with its own file explorer, git branch, terminal, and editor.**

Flux is a desktop IDE built for driving multiple Claude Code workstreams at once. Unlike a normal editor — one explorer, one window scope — every session in Flux gets its *own* explorer bound to that terminal's working directory, so you always know which project and branch each pane is on. Open a column per project, watch each session's status at a glance, and keep several agents working at the same time.

![Three Claude Code sessions side by side in Flux](docs/screenshot.png)

*Demo projects with sample terminal output.*

---

## Features

**Layout**
- **Side-by-side session columns** that flex to fill the window, split evenly by default.
- **Draggable dividers** between columns — rebalance any two neighbors while the columns always stay filling the window. Columns shrink to as little as 60px, and a narrow column's header collapses its labels then its tool buttons so it stays usable at a sliver.
- **Reorder columns** by dragging the `⠿` grip in a column header; the terminal keeps running through the move.
- Open/close columns and everything re-flows automatically.

**Per session**
- **Multi-root file explorer** with a lazy-loaded tree — show several folders in one pane, each a collapsible group, with add (`＋`) / remove (`✕`) controls for projects that span more than one location.
- **Live git branch badge**, updated on checkout.
- **Persistent terminal** (xterm.js + a GPU renderer) that keeps running across window reloads; scrollback is replayed on reattach, and sessions revive on app restart.
- **Context restore after a logout/quit** — when the machine kills your terminals, a revived session reloads its prior Claude conversation (`--resume`) rather than starting blank, then `/compact`s once it settles to keep the context lean.
- **Select & copy** from the terminal with **⌥+drag** — works even while a full-screen TUI is capturing the mouse; the selection auto-copies to the clipboard.
- **Blended compose input** — a text field that reads as the terminal's own bottom prompt line, but with full native editing (highlight, select-and-delete, undo) the terminal can't offer; `↵` sends to the session, `⇧↵` adds a newline. Toggle per column (`⌨`).
- **Links open in your browser** — clicking a URL in a terminal or editor opens your default browser, not an in-app window.
- **Embedded Monaco editor** (the VS Code editor) — open files in tabs, `⌘S` to save, dirty-state indicator. Loaded on demand, so terminal-only sessions launch fast.
- **Status dot**: 🟢 idle · 🔴 working · 🟡 needs your input.
- **Intent summary on the tab** — a short, synthesized description of what the session is *for*, generated locally (see below).

**Workflow**
- **⌘J** — instantly open a new Claude session in your home-base repo (no dialog); pick which folder that is from the toolbar (`⌘J → <folder>`).
- **+ New Session** — folder picker to start a session in any project (Claude launches *in* that directory).
- Every new terminal **auto-launches `claude`**, with a Flux-scoped config that enables the "needs input" bell and auto-approves common navigation/inspection commands (`cd`, `git`, `dbt`, and read-only tools) so resuming work doesn't stop to confirm.

**Themes**
- Flat, lightweight palettes: **Tokyo Night** (default), **Catppuccin Mocha**, **Nord**, **Gruvbox**, **GitHub Light**.
- Optional **macOS Glass** (native window vibrancy) for the frosted look — heavier to render, so it's opt-in.
- Switch from the toolbar; your choice persists.

---

## Local, private, $0 tab summaries

The intent summary on each tab is produced by a **small language model bundled inside the app** — **Llama 3.2 1B (Q4_K_M)**, run locally via `node-llama-cpp`. When a turn finishes, Flux reads that session's transcript and generates a short "what is this session about" line.

- **No API, no key, no quota** — it never calls out, so it's free and works offline.
- **Private** — your transcript never leaves the machine.
- **Light** — the model is loaded on demand and disposed after each summary: ~0 RAM at idle, ~1 GB + a 1–3s GPU burst (Apple Silicon Metal) when it runs, throttled to at most once every ~90s per session.
- **Downloaded once, not bundled** — to keep the installer small (~150 MB instead of ~920 MB), the ~770 MB model is fetched on first launch into your app-data dir (it survives app updates). A progress pill shows in the toolbar; until it finishes, tabs just show the terminal title. One-time internet connection required.
- **Accurate per session** — each session launches with its own `--session-id`, so its tab reads *its* transcript even when several sessions run in the same repo.

---

## Query a database beside the session

`⌘L` opens a Snowflake SQL console in the column, using a key-pair profile from
`~/.snowflake/connections.toml` with that profile's own role and warehouse. Claude can use the
same connection through `flux-sql "<sql>"`. Every query it runs shows in the console, and
statements that could delete existing data (drop, delete, truncate, replacing a table) wait for
your approval. Other writes, such as inserts and updates, run without asking, so point it at a
role with only the access you want Claude to have.

---

## Reaching a session from your phone

Every session's shell runs inside its own `tmux` session, so the same terminal can
be picked up from another device — Flux is just one of the clients looking at it.

Install tmux on the Mac (`brew install tmux`) and Tailscale on both the Mac and
the phone. Then SSH in from the phone and type:

```
flux                # what's running
flux open 2         # open the second one
flux open billing   # or open it by name
```

`flux` lists each session by what it's actually working on — the same summary the
tab shows in the app — so several columns on the same repo are still telling
apart:

```
  1. dark mode for the settings page
     web-app · nobody watching
  2. billing webhook failing on retry
     api-server · open on the laptop
  3. flaky login test cleanup
     api-server · nobody watching
```

`flux open <word>` matches on either line, and asks rather than guessing when
more than one session matches.

You are typing into the exact terminal that is open on the laptop; both screens
stay in sync, and each device gets its own size while it's the one being used.
`Ctrl-b` then `d` leaves it running and drops you back out.

`flux` is installed into `~/.local/bin` whenever the app starts, and refuses to
overwrite a `flux` command it didn't write.

Two things this changes on the laptop, both deliberate:

- **Quitting Flux no longer ends your sessions.** They keep running, detached, and
  the next launch reattaches to the live shells rather than asking Claude to
  `--resume` from a transcript. Closing a column with ✕ still ends that session
  for good.
- **The toolbar has a sleep toggle.** `☾ Sleeps` is normal behaviour. `☀ Awake`
  stops the Mac idling into sleep so unattended sessions keep working with the
  screen off. It needs mains power, closing the lid still sleeps, and a managed
  device's sleep policy still overrides it — so it is not a way to leave work
  running overnight on battery. It resets to off every launch on purpose.

Without tmux installed, none of this applies and sessions behave exactly as they
did before.

## Keyboard shortcuts

| Shortcut | Action |
|---|---|
| `⌘J` | New session in the home-base repo |
| `↵` / `⇧↵` | Compose box: send to the session / insert a newline |
| `⌥ + drag` | Select terminal text (auto-copies) |
| `⌘S` | Save the active editor tab |
| `⌘W` | Close (standard window/menu behavior) |

---

## Install (macOS, Apple Silicon)

**Prerequisite:** Flux is a shell *around* Claude Code — it doesn't bundle it. You need **Claude Code installed and logged in** on the machine first (`claude` on your `PATH`; run it once in a terminal to authenticate). On first launch Flux downloads the ~770 MB tab-summary model once (progress shows in the toolbar); it needs an internet connection that one time, and everything else works while it downloads.

1. Grab `Flux-<version>-arm64.dmg` from a build (see below) or a release, open it, and drag **Flux** to `/Applications`.
2. The app is **unsigned** (personal build), so first launch shows an "unidentified developer" warning. **Right-click the app → Open** (then confirm), or allow it in **System Settings → Privacy & Security**. If macOS says it's "damaged," clear the quarantine flag once: `xattr -cr /Applications/Flux.app`.

After that it opens normally. Requires an **Apple Silicon** Mac (arm64).

---

## Develop

```bash
npm install      # installs deps; rebuilds node-pty for Electron
npm run dev      # launch with hot reload
```

`node-llama-cpp` is an N-API addon, so it runs under Electron without a native rebuild. `node-pty` is rebuilt automatically via the `postinstall` hook.

**Dogfooding tip:** to work on Flux *in* Flux, use the installed `/Applications/Flux.app` as your stable editor, open `~/git/flux` via **+ New Session**, and run `npm run dev` for a separate live-preview window. Don't edit inside the same dev instance you're running — changes to the main/preload process restart that window. Run `npm run reinstall` to rebuild and refresh the installed app in one step.

---

## Build a standalone app

```bash
npm run dist     # → release/Flux-<version>-arm64.dmg  (+ release/mac-arm64/Flux.app)
```

The tab-summary model (~770 MB) is **not** bundled into the app or committed to git — the packaged app downloads it on first launch, keeping the dmg ~150 MB. For local dev you can pre-fetch it into `build/models/` with `npm run fetch-model` (Flux also checks that path), but it isn't required.

---

## How it works

- **Electron + React + TypeScript**, built with **electron-vite**.
- **Terminals:** `xterm.js` (+ WebGL renderer, fit, web-links) driving **`node-pty`** PTYs owned by the main process, so shells survive UI reloads.
- **Editor:** **Monaco** via `@monaco-editor/react` (loaded locally; workers bundled by Vite), code-split and lazy-loaded so it only loads when you open a file.
- **State:** **zustand** with `localStorage` persistence for sessions, layout, and theme.
- **Summaries:** **`node-llama-cpp`** + a bundled GGUF model; each session runs with a dedicated `--session-id`, and its transcript is read from `~/.claude/projects/…`.
- **Throughput:** PTY output is coalesced per frame in the main process, so many busy sessions don't flood the renderer with per-chunk IPC.
- **Packaging:** **electron-builder** — the model is bundled as an `extraResource`, native modules are `asarUnpack`ed.

It's assembled from the same three core pieces as VS Code — **Electron** (shell), **Monaco** (editor), **xterm.js** (terminal) — with the difference being the per-session explorer/branch layout that lets you run many agents at once.

---

## Known limitations

- **macOS / Apple Silicon (arm64) only** at the moment (the packaged native modules target arm64 + Metal).
- **Unsigned build** — Gatekeeper prompts on first open (right-click → Open).
- **Across a full app quit**, columns revive and each session reloads its Claude conversation (`--resume` + `/compact`), but the shell *process* and its terminal scrollback restart fresh. (Only sessions started with a saved transcript resume; a re-`/compact` is best-effort, sent once output settles.)
- **Working-directory tracking** (following Claude as it `cd`s) is a best-effort heuristic parsed from terminal output; adding the folder yourself via the explorer's **`＋`** is the reliable way to browse any directory.
- The **🟡 "needs input" dot** depends on Claude Code ringing the terminal bell (Flux enables this per-session); the 🟢/🔴 states are always reliable.
- Claude Code's **"cd before git" safety prompt** can't be disabled — Flux sidesteps it by launching each session *inside* its project.

---

## Release notes

See [CHANGELOG.md](CHANGELOG.md).

## License

[MIT](LICENSE)
