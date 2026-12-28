import { execFile } from 'node:child_process'
import { promisify } from 'node:util'
import fs from 'node:fs'
import path from 'node:path'
import type { WebContents } from 'electron'
import { IPC } from '../shared/ipc'

const execFileAsync = promisify(execFile)

/** Current branch (or short SHA when detached / empty string on failure). */
export async function currentBranch(root: string): Promise<string> {
  try {
    const { stdout } = await execFileAsync('git', ['rev-parse', '--abbrev-ref', 'HEAD'], {
      cwd: root
    })
    const name = stdout.trim()
    if (name && name !== 'HEAD') return name
    const { stdout: sha } = await execFileAsync('git', ['rev-parse', '--short', 'HEAD'], {
      cwd: root
    })
    return sha.trim()
  } catch {
    return ''
  }
}

const watchers = new Map<string, fs.FSWatcher>()

/**
 * Watch .git/HEAD so branch checkouts push a fresh branch name to the renderer.
 * Debounced because git rewrites HEAD in a couple of steps during checkout.
 */
export function watchBranch(sender: WebContents, root: string): void {
  if (watchers.has(root)) return
  const headPath = path.join(root, '.git', 'HEAD')
  if (!fs.existsSync(headPath)) return

  let timer: NodeJS.Timeout | null = null
  const watcher = fs.watch(headPath, () => {
    if (timer) clearTimeout(timer)
    timer = setTimeout(async () => {
      const branch = await currentBranch(root)
      if (!sender.isDestroyed()) sender.send(IPC.git.changed(root), branch)
    }, 150)
  })
  watchers.set(root, watcher)
}

export function closeWatchers(): void {
  for (const w of watchers.values()) w.close()
  watchers.clear()
}
