import fs from 'node:fs/promises'
import path from 'node:path'
import { execFile } from 'node:child_process'
import type { DirEntry } from '../shared/ipc'

// Directories we never want to expand in the explorer for a dbt/node repo.
const IGNORED = new Set([
  '.git',
  'node_modules',
  'target',
  'dbt_packages',
  'logs',
  '.DS_Store',
  '__pycache__',
  '.venv',
  '.vite',
  'out'
])

/** List immediate children of a directory (lazy — expanded on demand). */
export async function listDir(dirPath: string): Promise<DirEntry[]> {
  const dirents = await fs.readdir(dirPath, { withFileTypes: true })
  const entries: DirEntry[] = dirents
    .filter((d) => !IGNORED.has(d.name))
    .map((d) => ({
      name: d.name,
      path: path.join(dirPath, d.name),
      isDir: d.isDirectory()
    }))

  // Directories first, then files, each alphabetical.
  entries.sort((a, b) => {
    if (a.isDir !== b.isDir) return a.isDir ? -1 : 1
    return a.name.localeCompare(b.name)
  })
  return entries
}

export async function readFile(filePath: string): Promise<string> {
  return fs.readFile(filePath, 'utf8')
}

export async function writeFile(filePath: string, content: string): Promise<void> {
  await fs.writeFile(filePath, content, 'utf8')
}

/**
 * Given a path a terminal cd'd into, return the directory to root the explorer
 * at: its git repo top-level (so we land on the project, not a subfolder), or
 * the directory itself if it isn't in a repo. null if it isn't a real dir.
 */
export async function projectRoot(dirPath: string): Promise<string | null> {
  try {
    const st = await fs.stat(dirPath)
    if (!st.isDirectory()) return null
  } catch {
    return null
  }
  return new Promise((resolve) => {
    execFile('git', ['-C', dirPath, 'rev-parse', '--show-toplevel'], (err, stdout) => {
      resolve(err ? dirPath : stdout.trim() || dirPath)
    })
  })
}
