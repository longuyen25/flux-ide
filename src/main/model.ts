// The tab-summary model is NOT bundled in the app (it's ~770 MB and would make
// the installer ~920 MB). Instead the app ships small and downloads the model
// once, on first launch, into the user's app-data dir — which survives app
// updates. Until it arrives, summaries fall back to the terminal title.
import { app } from 'electron'
import fs from 'node:fs'
import path from 'node:path'
import { Readable } from 'node:stream'
import { pipeline } from 'node:stream/promises'
import type { ModelStatus } from '../shared/ipc'

export const MODEL_FILE = 'Llama-3.2-1B-Instruct-Q4_K_M.gguf'
const MODEL_URL =
  'https://huggingface.co/bartowski/Llama-3.2-1B-Instruct-GGUF/resolve/main/' +
  'Llama-3.2-1B-Instruct-Q4_K_M.gguf?download=true'
const MIN_BYTES = 600 * 1024 * 1024 // sanity floor (~770 MB expected)
const PROGRESS_MS = 400 // throttle progress events to the renderer

function userModelPath(): string {
  return path.join(app.getPath('userData'), 'models', MODEL_FILE)
}

/** Model locations in priority order: downloaded, legacy-bundled, dev. */
function candidates(): string[] {
  return [
    userModelPath(),
    path.join(process.resourcesPath || '', 'models', MODEL_FILE), // legacy bundled builds
    path.join(app.getAppPath(), 'build', 'models', MODEL_FILE) // dev checkout
  ]
}

/** The path to a present, valid model, or null if it isn't available yet. */
export function resolveModelPath(): string | null {
  for (const p of candidates()) {
    try {
      if (p && fs.statSync(p).size > MIN_BYTES) return p
    } catch {
      /* not at this location */
    }
  }
  return null
}

let downloading: Promise<void> | null = null

/**
 * Ensure the model is on disk, downloading it once to app-data if missing.
 * Safe to call repeatedly — the download runs at most once. `onStatus` reports
 * progress; failures resolve to an error status (summaries just stay disabled)
 * and allow a retry on the next call.
 */
export async function ensureModel(onStatus: (s: ModelStatus) => void): Promise<void> {
  if (resolveModelPath()) {
    onStatus({ state: 'ready' })
    return
  }
  if (downloading) return downloading

  downloading = (async () => {
    const dest = userModelPath()
    const tmp = dest + '.part'
    try {
      fs.mkdirSync(path.dirname(dest), { recursive: true })
      const res = await fetch(MODEL_URL)
      if (!res.ok || !res.body) throw new Error(`HTTP ${res.status}`)
      const total = Number(res.headers.get('content-length') || 0)
      let received = 0
      let lastEmit = 0
      const src = Readable.fromWeb(res.body as Parameters<typeof Readable.fromWeb>[0])
      src.on('data', (chunk: Buffer) => {
        received += chunk.length
        const now = Date.now()
        if (now - lastEmit > PROGRESS_MS) {
          lastEmit = now
          onStatus({ state: 'downloading', received, total })
        }
      })
      await pipeline(src, fs.createWriteStream(tmp))
      const size = fs.statSync(tmp).size
      if (size < MIN_BYTES) {
        fs.unlinkSync(tmp)
        throw new Error(`downloaded file too small (${Math.round(size / 1e6)} MB)`)
      }
      fs.renameSync(tmp, dest)
      onStatus({ state: 'ready' })
    } catch (e) {
      try {
        if (fs.existsSync(tmp)) fs.unlinkSync(tmp)
      } catch {
        /* ignore cleanup failure */
      }
      downloading = null // let a later call retry
      onStatus({ state: 'error', message: (e as Error).message })
    }
  })()
  return downloading
}
