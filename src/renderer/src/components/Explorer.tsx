import { useEffect, useState } from 'react'
import { useDeck, type Session } from '../store'
import type { DirEntry } from '../../../shared/ipc'

const basename = (p: string): string => p.replace(/\/+$/, '').split('/').pop() || p

function Node({
  entry,
  depth,
  onOpenFile
}: {
  entry: DirEntry
  depth: number
  onOpenFile: (e: DirEntry) => void
}): JSX.Element {
  const [expanded, setExpanded] = useState(false)
  const [children, setChildren] = useState<DirEntry[] | null>(null)

  async function toggle(): Promise<void> {
    if (entry.isDir) {
      if (!expanded && children === null) {
        setChildren(await window.api.fs.list(entry.path))
      }
      setExpanded((v) => !v)
    } else {
      onOpenFile(entry)
    }
  }

  return (
    <div>
      <div
        className="tree-row"
        style={{ paddingLeft: 6 + depth * 12 }}
        onClick={toggle}
        title={entry.name}
      >
        <span className="tree-caret">{entry.isDir ? (expanded ? '▾' : '▸') : ''}</span>
        <span className="tree-icon">{entry.isDir ? '📁' : '📄'}</span>
        <span className="tree-name">{entry.name}</span>
      </div>
      {expanded &&
        children?.map((c) => (
          <Node key={c.path} entry={c} depth={depth + 1} onOpenFile={onOpenFile} />
        ))}
    </div>
  )
}

/** One explorer root: a collapsible group headed by the folder's basename. */
function RootFolder({
  path,
  removable,
  onRemove,
  onOpenFile
}: {
  path: string
  removable: boolean
  onRemove: () => void
  onOpenFile: (e: DirEntry) => void
}): JSX.Element {
  const [expanded, setExpanded] = useState(true)
  const [children, setChildren] = useState<DirEntry[] | null>(null)

  // Keyed by path in the parent, so this remounts (and reloads) if the path
  // changes — a plain mount-time load is enough.
  useEffect(() => {
    window.api.fs.list(path).then(setChildren)
  }, [path])

  return (
    <div className="root-group">
      <div className="root-head" onClick={() => setExpanded((v) => !v)} title={path}>
        <span className="tree-caret">{expanded ? '▾' : '▸'}</span>
        <span className="root-head-name">{basename(path)}</span>
        {removable && (
          <button
            className="root-remove"
            title="Remove this folder from the explorer"
            onClick={(e) => {
              e.stopPropagation()
              onRemove()
            }}
          >
            ✕
          </button>
        )}
      </div>
      {expanded &&
        children?.map((c) => <Node key={c.path} entry={c} depth={1} onOpenFile={onOpenFile} />)}
    </div>
  )
}

export function Explorer({
  session,
  width
}: {
  session: Session
  width: number
}): JSX.Element {
  const openFile = useDeck((s) => s.openFile)
  // Effective roots: the explicit folder list, or just cwd for older sessions.
  const roots = session.folderRoots?.length ? session.folderRoots : [session.cwd]

  async function addFolder(): Promise<void> {
    const folder = await window.api.dialog.pickFolder()
    if (folder) useDeck.getState().addFolderRoot(session.id, folder)
  }

  return (
    <div className="explorer" style={{ width }}>
      <div className="explorer-head">
        <span className="explorer-head-name">Explorer</span>
        <button className="explorer-add" title="Add a folder to this explorer" onClick={addFolder}>
          ＋
        </button>
      </div>
      <div className="tree">
        {roots.map((path) => (
          <RootFolder
            key={path}
            path={path}
            removable={roots.length > 1}
            onRemove={() => useDeck.getState().removeFolderRoot(session.id, path)}
            onOpenFile={(f) => openFile(session.id, { path: f.path, name: f.name })}
          />
        ))}
      </div>
    </div>
  )
}
