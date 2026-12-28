// Runs every session's shell inside its own tmux session, so the same terminal
// can be picked up from another machine — phone over Tailscale, say — with
// `tmux attach`. Flux is then just one of the clients looking at it.
//
// Two things fall out of this for free:
//  - A Flux restart reattaches to the session that is still running, rather than
//    killing the shell and asking Claude to --resume from its transcript. The
//    conversation survives because the process never died.
//  - Closing the laptop lid doesn't end anything. The work carries on (as far as
//    macOS lets it) and is still there when you attach again.
//
// It degrades quietly: if tmux isn't installed the shell is spawned exactly as
// it was before.

import { execFile } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createHash } from 'node:crypto'

/** `which tmux`, resolved once through a login shell. */
let lookup: Promise<string | null> | null = null

/**
 * Where tmux lives, or null if it isn't installed.
 *
 * Resolved through the user's login shell, not process.env.PATH: a GUI app on
 * macOS inherits launchd's PATH, which has no /opt/homebrew/bin in it, so a
 * plain lookup finds nothing on a machine where tmux is plainly installed.
 */
export function tmuxPath(shell: string): Promise<string | null> {
  if (!lookup) {
    lookup = new Promise((resolve) => {
      execFile(shell, ['-l', '-i', '-c', 'command -v tmux'], { timeout: 5000 }, (err, stdout) => {
        const found = stdout.trim().split('\n').pop()?.trim()
        resolve(err || !found ? null : found)
      })
    })
  }
  return lookup
}

/**
 * The tmux session name for a Flux session: readable enough to pick out of
 * `tmux ls` on a phone, unique enough that two columns on the same repo don't
 * collide. tmux forbids `.` and `:` in names; everything else is normalised so
 * the name never needs quoting at the far end.
 */
export function sessionName(id: string, cwd: string): string {
  const slug =
    path
      .basename(cwd)
      .replace(/[^A-Za-z0-9]+/g, '-')
      .replace(/^-|-$/g, '')
      .slice(0, 16)
      .toLowerCase() || 'session'
  // Hash the whole id. Ids are `s<Date.now()>_<n>`, so their first 6 characters are
  // the same for every column opened within ~2.7 hours: two columns then shared one
  // tmux session and every keystroke went to both.
  return `flux-${slug}-${createHash('sha1').update(id).digest('hex').slice(0, 6)}`
}

/**
 * The shell command that puts `inner` inside a tmux session and attaches to it.
 *
 * `has-session ||  new-session -d` rather than `new-session -A`, because the
 * session's options have to be set on a session that exists but hasn't been
 * attached yet, and -A gives no gap to do that in. Attaching is a separate step
 * for the same reason.
 *
 * Two options are set per session, not globally — Flux must not reach into the
 * user's own tmux config:
 *  - window-size latest: with a phone and a laptop attached at once, tmux would
 *    otherwise shrink the window to the smaller of the two for both. `latest`
 *    sizes to whichever client was touched last, so each device is usable while
 *    it's the one being typed into.
 *  - mouse on: tmux swallows the scroll wheel otherwise, and a plain shell in a
 *    Flux column loses its scrollback. Applications that ask for mouse reporting
 *    (Claude's TUI) still receive events, so this costs the TUI nothing.
 *
 * Env is passed explicitly with -e: the tmux SERVER is a daemon that outlives
 * any one Flux launch and hands its own environment to new sessions, so the
 * per-session values `flux-sql` needs (which column am I? which socket?) would
 * otherwise be whatever the first session ever created happened to have.
 */
export function tmuxArgs(
  tmux: string,
  shell: string,
  name: string,
  cwd: string,
  inner: string,
  env: Record<string, string>
): string[] {
  const t = sq(tmux)
  const target = sq(`=${name}`) // exact match, for the session-target commands
  const plain = sq(name)
  const passEnv = Object.entries(env)
    .map(([k, v]) => `-e ${sq(`${k}=${v}`)}`)
    .join(' ')

  const script = [
    `${t} has-session -t ${target} 2>/dev/null ||`,
    `  ${t} new-session -d -s ${sq(name)} -c ${sq(cwd)} ${passEnv} ${sq(inner)}`,
    // Plain name, not the `=` exact-match form: set-option resolves its target as
    // a window, where `=` is not valid and the whole call fails silently. And
    // window-size is a WINDOW option (-w) while mouse is a session one — set the
    // wrong scope and tmux errors rather than warning. Both verified against
    // tmux 3.6a.
    // Tell tmux that the terminal it is talking to (xterm.js, via TERM=
    // xterm-256color) really does do 24-bit colour. Without it tmux quantises
    // everything to 256 and the Flux themes visibly shift. Server-scoped because
    // terminal-features is, and appended rather than set so a user's own tmux
    // config isn't overwritten.
    `${t} set-option -ags terminal-features ',xterm-256color:RGB' >/dev/null 2>&1`,
    `${t} set-option -w -t ${plain} window-size latest >/dev/null 2>&1`,
    `${t} set-option -t ${plain} mouse on >/dev/null 2>&1`,
    // The green status bar duplicates what Flux's column header already shows.
    `${t} set-option -t ${plain} status off >/dev/null 2>&1`,
    `exec ${t} attach-session -t ${target}`
  ].join('\n')

  return ['-l', '-i', '-c', script]
}

/**
 * Record what a session is working on, as a tmux user option on the session
 * itself. The `flux` command reads it back out, so a phone sees "dark mode
 * settings page" rather than three columns all called `web-app`.
 *
 * It lives on the tmux session rather than in a file because that is where its
 * lifetime belongs: the label cannot outlive, or go stale against, the thing it
 * describes.
 */
export function setDescription(tmux: string, name: string, label: string): void {
  // One line, and short enough to read on a phone.
  const clean = label.replace(/\s+/g, ' ').trim().slice(0, 60)
  if (!clean) return
  execFile(tmux, ['set-option', '-t', name, '@flux_title', clean], () => {
    /* session already gone */
  })
}

/**
 * End a tmux session. Called only on an explicit close (the ✕ on a column), to
 * match what closing a column has always meant: the shell is gone. Detaching —
 * a window reload, a quit, a laptop that slept — deliberately leaves it running.
 */
export function killSession(tmux: string, name: string): void {
  execFile(tmux, ['kill-session', '-t', `=${name}`], () => {
    /* already gone, or the server is down — either way there's nothing to kill */
  })
}

/** POSIX single-quote, matching claude.ts — nested quotes in `inner` survive. */
function sq(s: string): string {
  return `'${s.replace(/'/g, `'\\''`)}'`
}

// ---------------------------------------------------------------- the `flux` command

// Marker line. Flux only ever overwrites a file it can see it wrote itself, so
// someone else's `flux` on the PATH is left alone.
const CLI_MARKER = '# managed by the Flux app — safe to delete, it comes back on next launch'

/**
 * A `flux` command for the phone, because `tmux attach -t flux-web-app-3a2b1c`
 * is not something anyone wants to type on a touchscreen at a bus stop.
 *
 *   flux            what's running
 *   flux open 2     open the second one
 *   flux open dbt   open the one whose folder matches
 *
 * Deliberately POSIX sh with no dependencies: it has to work from whatever SSH
 * client happens to be on the phone, under whatever shell the connection lands
 * in.
 */
const CLI = `#!/bin/sh
${CLI_MARKER}
#
# Reach the terminals running inside the Flux app on this Mac.

TMUX=\${FLUX_TMUX:-$(command -v tmux 2>/dev/null)}

if [ -z "$TMUX" ]; then
  echo "tmux isn't installed, so there's nothing to connect to."
  echo "Install it on the Mac with:  brew install tmux"
  exit 1
fi

# name|attached|what it's working on, one per line, Flux's sessions only.
sessions() {
  "$TMUX" list-sessions -F '#{session_name}|#{?session_attached,yes,no}|#{@flux_title}' 2>/dev/null |
    grep '^flux-'
}

# flux-web-app-3a2b1c -> web-app
folder() {
  echo "$1" | sed -e 's/^flux-//' -e 's/-[0-9a-z]*$//'
}

list() {
  if [ -z "$(sessions)" ]; then
    echo "Nothing running. Open a session in Flux on the Mac first."
    return 1
  fi
  # Two lines each, not a table: several sessions in one repo differ only by what
  # they are working on, and that is the line that has to be readable on a phone.
  # The loop runs in a subshell (right-hand side of a pipe), so the counter can't
  # outlive it — fine, everything it counts is printed from in there.
  i=0
  sessions | while IFS='|' read -r name attached what; do
    i=$((i + 1))
    if [ "$attached" = "yes" ]; then
      note="open on the laptop"
    else
      note="nobody watching"
    fi
    [ -n "$what" ] || what="(no summary yet)"
    printf '  %s. %s\\n     %s · %s\\n' "$i" "$what" "$(folder "$name")" "$note"
  done
  echo
  echo "Open one with:  flux open 1"
}

open_session() {
  want=$1
  if [ -z "$want" ]; then
    # Exactly one session and no argument — obviously that one.
    if [ "$(sessions | wc -l | tr -d ' ')" = "1" ]; then
      line=$(sessions)
    else
      echo "Which one?"
      echo
      list
      exit 1
    fi
  elif echo "$want" | grep -q '^[0-9][0-9]*$'; then
    line=$(sessions | sed -n "\${want}p")
  else
    # Match on the folder OR on what the session is working on, so both
    # "flux open web" and "flux open billing" find the same thing.
    matches=$(sessions | grep -i -- "$want")
    # Three columns on one repo all match the repo name. Asking beats guessing.
    if [ "$(echo "$matches" | grep -c .)" -gt 1 ]; then
      echo "More than one thing matches '$want' — say which:"
      echo
      list
      exit 1
    fi
    line=$matches
  fi

  if [ -z "$line" ]; then
    echo "Nothing matches '$want'."
    echo
    list
    exit 1
  fi

  target=$(echo "$line" | cut -d'|' -f1)
  what=$(echo "$line" | cut -d'|' -f3)
  [ -n "$what" ] || what=$(folder "$target")

  echo "Opening: $what"
  echo "Press Ctrl-b then d to leave it running."
  sleep 1
  exec "$TMUX" attach-session -t "=$target"
}

case "$1" in
  '' | list | ls | sessions) list ;;
  open | o | attach) shift; open_session "$1" ;;
  help | -h | --help)
    echo "flux              what's running on the Mac"
    echo "flux open         open it (when there's only one)"
    echo "flux open 2       open the second one in the list"
    echo "flux open dbt     open the one whose folder matches"
    ;;
  *)
    # A bare name or number is the obvious thing to type — treat it as open.
    open_session "$1"
    ;;
esac
`

/**
 * Install `flux` into ~/.local/bin, which is already on the PATH of a login
 * shell — including the one an SSH connection from a phone lands in. The app's
 * own bin dir (where flux-sql lives) is no good here: Flux puts that on the PATH
 * of the shells IT spawns, and an SSH session is not one of those.
 */
export function writeCli(): void {
  const dir = path.join(os.homedir(), '.local', 'bin')
  const file = path.join(dir, 'flux')
  try {
    // Don't clobber a `flux` that belongs to someone else.
    if (fs.existsSync(file) && !fs.readFileSync(file, 'utf8').includes(CLI_MARKER)) {
      console.error(`[flux-cli] ${file} exists and isn't ours — leaving it alone`)
      return
    }
    fs.mkdirSync(dir, { recursive: true })
    fs.writeFileSync(file, CLI, { mode: 0o755 })
    fs.chmodSync(file, 0o755) // mode is only honoured on create
  } catch (e) {
    console.error(`[flux-cli] not installed: ${(e as Error).message}`)
  }
}
