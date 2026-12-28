// How Flux launches Claude Code inside a session's PTY. Kept in the main process
// because the resume-vs-fresh decision depends on the transcript file on disk.

// Settings merged into Flux-launched Claude sessions only (via --settings — the
// user's global config and other terminals are untouched):
//  - terminal_bell drives the yellow "needs input" dot (default channel is
//    silent in a plain terminal).
//  - allow-rules auto-approve navigation/inspection so "resume work" doesn't
//    stop to confirm cd/git/dbt. Write/destructive commands and any DENY rules
//    (compliance plugins) still gate.
const CLAUDE_SETTINGS = JSON.stringify({
  preferredNotifChannel: 'terminal_bell',
  permissions: {
    allow: [
      'Bash(cd:*)',
      'Bash(git:*)',
      'Bash(dbt:*)',
      'Bash(echo:*)',
      'Bash(ls:*)',
      'Bash(cat:*)',
      'Bash(pwd:*)',
      'Bash(grep:*)',
      'Bash(find:*)',
      'Bash(head:*)',
      'Bash(tail:*)',
      'Bash(wc:*)',
      // Node toolchain — so working ON Flux itself (npm run dev/dist, node
      // scripts, npx) doesn't stop to confirm.
      'Bash(npm:*)',
      'Bash(node:*)',
      'Bash(npx:*)',
      // The SQL bridge. Safe to auto-allow because the gate lives in Flux, not
      // in Claude's permission layer: anything that could delete data stops
      // for the user's approval inside the app regardless of this rule.
      'Bash(flux-sql:*)'
    ]
  }
})

/**
 * Told to every Flux-launched session, because `flux-sql` is invisible otherwise
 * — there's no way for Claude to discover a command that exists only inside this
 * app. Kept short: it competes for attention with the user's own CLAUDE.md.
 */
const FLUX_PROMPT = [
  'You are running inside Flux, a desktop IDE for parallel Claude Code sessions.',
  'This session has a Snowflake SQL console beside it, and you can use it:',
  '`flux-sql "<sql>"` runs a statement on that console\'s connection and prints',
  'the rows back to you, using the role selected in that console. Statements that',
  'could delete existing data stop for the user to approve in the app, so expect a',
  'pause, and never assume a write succeeded without reading the output.',
  'Results are capped at 200 rows — aggregate or LIMIT rather than selecting all.'
].join(' ')

/**
 * The shell command that boots Claude in a session.
 *  - resume=false → `--session-id <uuid>`: creates a new session with that id,
 *    so its transcript is written to a predictable path.
 *  - resume=true  → `--resume <uuid>`: reloads that session's saved transcript,
 *    restoring the conversation after the PTY was killed (e.g. laptop logout).
 * Both interoperate: a session created with --session-id resumes with --resume.
 */
export function claudeLaunch(
  sessionId: string | undefined,
  resume: boolean,
  extra: { model?: string; prompt?: string } = {}
): string {
  const flag = !sessionId ? '' : resume ? `--resume ${sessionId} ` : `--session-id ${sessionId} `
  const model = extra.model ? `--model ${sq(extra.model)} ` : ''
  // The prompt goes last, after `--`, so nothing in it can be read as a flag. Only
  // on a fresh launch: re-sending it on --resume would start the work over.
  const prompt = !resume && extra.prompt ? ` -- ${sq(extra.prompt)}` : ''
  return `claude ${flag}${model}--settings ${sq(CLAUDE_SETTINGS)} --append-system-prompt ${sq(FLUX_PROMPT)}${prompt}`
}

/**
 * The shell argv that runs `boot` as the login shell's OWN work, then hands the
 * same PTY to an interactive shell so the user still gets a prompt when Claude
 * exits.
 *
 * This exists instead of typing the boot line at a prompt, which raced the
 * shell's startup: Flux waited a fixed delay and then wrote the command, so on a
 * slow boot (notably the first seconds after the machine wakes from sleep) the
 * keystrokes arrived before zsh's line editor was up. The terminal echoed the
 * text, the editor then redrew it as an unsubmitted prompt line, and the session
 * just sat there never launching. Passing it as argv has no such window — and it
 * also sidesteps the tty's ~1KB canonical-mode line limit, which this command
 * (>1000 bytes) is close enough to that a slow enough wake could truncate it.
 *
 * `-i` is required, not cosmetic: .zshrc is only sourced for interactive shells,
 * and that is where PATH additions (pyenv, dbt, gcloud) and env vars live. A
 * plain `-l -c` boots Claude with a half-built environment.
 */
export function shellBootArgs(shell: string, boot: string): string[] {
  return ['-l', '-i', '-c', bootScript(shell, boot)]
}

/**
 * The same script as a bare string, for the tmux path: there the script is run
 * by tmux inside the session rather than by the shell Flux spawned, so it has to
 * be passed along as one argument instead of as the shell's own argv.
 *
 * `boot` null = a plain terminal with nothing to launch, which still needs the
 * interactive shell on the end so the pane isn't empty.
 */
export function bootScript(shell: string, boot: string | null): string {
  const tail = `exec ${sq(shell)} -l -i`
  return boot ? `${boot}\n${tail}` : tail
}

/**
 * POSIX single-quote a string for the boot command. The settings JSON has no
 * apostrophes today but the system prompt is English prose, where one is a
 * matter of time — and an unescaped `'` here doesn't fail loudly, it silently
 * mangles the command the shell runs. `'\''` is the standard escape: close the
 * quote, emit a literal quote, reopen.
 */
function sq(s: string): string {
  return `'${s.replace(/'/g, `'\\''`)}'`
}
