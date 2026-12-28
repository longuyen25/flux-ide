import { useEffect, useRef, useState } from 'react'
import Editor, { type OnMount } from '@monaco-editor/react'
import { languageFor } from '../monacoSetup'

export function EditorView({ filePath }: { filePath: string }): JSX.Element {
  const [value, setValue] = useState<string>('')
  const [dirty, setDirty] = useState(false)
  const [loading, setLoading] = useState(true)
  const savedRef = useRef<string>('')

  useEffect(() => {
    let alive = true
    setLoading(true)
    window.api.fs.read(filePath).then((content) => {
      if (!alive) return
      savedRef.current = content
      setValue(content)
      setDirty(false)
      setLoading(false)
    })
    return () => {
      alive = false
    }
  }, [filePath])

  async function save(latest: string): Promise<void> {
    await window.api.fs.write(filePath, latest)
    savedRef.current = latest
    setDirty(false)
  }

  const onMount: OnMount = (editor, monaco) => {
    editor.addCommand(monaco.KeyMod.CtrlCmd | monaco.KeyCode.KeyS, () => {
      save(editor.getValue())
    })
  }

  return (
    <div className="editor-wrap">
      <div className="editor-status">
        {filePath}
        {dirty ? ' • unsaved (⌘S)' : loading ? ' • loading…' : ' • saved'}
      </div>
      <div className="editor-host">
        <Editor
          theme="vs-dark"
          path={filePath}
          language={languageFor(filePath)}
          value={value}
          onMount={onMount}
          onChange={(v) => {
            const next = v ?? ''
            setValue(next)
            setDirty(next !== savedRef.current)
          }}
          options={{
            fontSize: 12,
            minimap: { enabled: false },
            automaticLayout: true,
            scrollBeyondLastLine: false,
            tabSize: 2
          }}
        />
      </div>
    </div>
  )
}
