// Wire Monaco to load locally (no CDN — CSP forbids it) and use Vite-bundled
// web workers.
//
// EVERY module that mounts an @monaco-editor/react <Editor> must import this
// first. Without the `loader.config` below the library fetches Monaco from
// jsDelivr, the CSP blocks it, and the editor sits on "Loading…" forever with no
// error surfaced. It is deliberately NOT imported from main.tsx: that pulled a
// ~7.5MB graph into the entry chunk, so it belongs in the lazy chunks that
// actually need it (EditorView, SqlConsole). Importing it from several places is
// free — the module body runs once.
import * as monaco from 'monaco-editor'
import { loader } from '@monaco-editor/react'
import editorWorker from 'monaco-editor/esm/vs/editor/editor.worker?worker'
import jsonWorker from 'monaco-editor/esm/vs/language/json/json.worker?worker'
import cssWorker from 'monaco-editor/esm/vs/language/css/css.worker?worker'
import htmlWorker from 'monaco-editor/esm/vs/language/html/html.worker?worker'
import tsWorker from 'monaco-editor/esm/vs/language/typescript/ts.worker?worker'

self.MonacoEnvironment = {
  getWorker(_workerId: string, label: string) {
    if (label === 'json') return new jsonWorker()
    if (label === 'css' || label === 'scss' || label === 'less') return new cssWorker()
    if (label === 'html' || label === 'handlebars' || label === 'razor') return new htmlWorker()
    if (label === 'typescript' || label === 'javascript') return new tsWorker()
    return new editorWorker()
  }
}

loader.config({ monaco })

/** Map a file extension to a Monaco language id. */
export function languageFor(path: string): string {
  const ext = path.split('.').pop()?.toLowerCase() ?? ''
  const map: Record<string, string> = {
    sql: 'sql',
    yml: 'yaml',
    yaml: 'yaml',
    json: 'json',
    md: 'markdown',
    py: 'python',
    js: 'javascript',
    jsx: 'javascript',
    ts: 'typescript',
    tsx: 'typescript',
    sh: 'shell',
    toml: 'ini',
    ini: 'ini',
    css: 'css',
    html: 'html'
  }
  return map[ext] ?? 'plaintext'
}
