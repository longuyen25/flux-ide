// Ensures the bundled summarizer model is present before packaging.
// Idempotent: skips the download if the file already exists at the right size.
// Runs automatically via the `predist` npm hook; also runnable directly.
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { Readable } from 'node:stream'
import { pipeline } from 'node:stream/promises'

const FILE = 'Llama-3.2-1B-Instruct-Q4_K_M.gguf'
const URL =
  'https://huggingface.co/bartowski/Llama-3.2-1B-Instruct-GGUF/resolve/main/' +
  'Llama-3.2-1B-Instruct-Q4_K_M.gguf?download=true'
const MIN_BYTES = 600 * 1024 * 1024 // sanity floor (~770 MB expected)

const here = path.dirname(fileURLToPath(import.meta.url))
const dir = path.join(here, '..', 'build', 'models')
const dest = path.join(dir, FILE)

const mb = (n) => Math.round(n / 1e6)

if (fs.existsSync(dest) && fs.statSync(dest).size > MIN_BYTES) {
  console.log(`✓ model already present (${mb(fs.statSync(dest).size)} MB) — skipping download`)
  process.exit(0)
}

fs.mkdirSync(dir, { recursive: true })
console.log(`Downloading ${FILE} (~770 MB)…`)
const res = await fetch(URL)
if (!res.ok || !res.body) {
  console.error(`✗ download failed: HTTP ${res.status}`)
  process.exit(1)
}
const tmp = dest + '.part'
await pipeline(Readable.fromWeb(res.body), fs.createWriteStream(tmp))
const size = fs.statSync(tmp).size
if (size < MIN_BYTES) {
  fs.unlinkSync(tmp)
  console.error(`✗ downloaded file too small (${mb(size)} MB) — aborting`)
  process.exit(1)
}
fs.renameSync(tmp, dest)
console.log(`✓ saved ${dest} (${mb(size)} MB)`)
