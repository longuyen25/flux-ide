import { useEffect, useState } from 'react'
import { useDeck } from '../store'
import { openNewSession, pickHomeBase } from '../actions'
import { THEMES } from '../themes'
import type { ModelStatus } from '../../../shared/ipc'

const basename = (p: string): string => p.replace(/\/+$/, '').split('/').pop() || p

export function Toolbar(): JSX.Element {
  const count = useDeck((s) => s.sessions.length)
  const themeId = useDeck((s) => s.themeId)
  const setTheme = useDeck((s) => s.setTheme)
  const homeBase = useDeck((s) => s.homeBase)

  // Keep-awake. Deliberately NOT persisted: it defaults back to off every launch,
  // because the failure mode of remembering it is a work laptop that quietly
  // never sleeps again.
  const [awake, setAwake] = useState(false)
  useEffect(() => {
    window.api.power.isAwake().then(setAwake)
  }, [])

  // One-time first-launch download of the local tab-summary model.
  const [model, setModel] = useState<ModelStatus | null>(null)
  useEffect(() => window.api.model.onStatus(setModel), [])
  const dl =
    model?.state === 'downloading'
      ? model.total
        ? `${Math.round((model.received / model.total) * 100)}%`
        : `${Math.round(model.received / 1e6)} MB`
      : null

  return (
    <div className="toolbar">
      <span className="brand">Flux</span>
      <button className="btn" onClick={openNewSession} title="New session (folder picker)">
        + New Session
      </button>
      <button
        className="btn"
        onClick={pickHomeBase}
        title="Set the folder ⌘J opens at (click to change)"
      >
        <span className="kbd">⌘J</span> → {homeBase ? basename(homeBase) : 'home'}
      </button>
      <span className="spacer" />
      {dl && (
        <span className="model-dl" title="Downloading the local tab-summary model — one time, runs in the background">
          ↓ summary model {dl}
        </span>
      )}
      {model?.state === 'error' && (
        <span className="model-dl error" title={model.message}>
          summary model unavailable
        </span>
      )}
      <button
        className={`btn awake ${awake ? 'on' : ''}`}
        onClick={() => window.api.power.keepAwake(!awake).then(setAwake)}
        title={
          awake
            ? 'Staying awake — sessions keep running with the screen off. Needs power; closing the lid still sleeps.'
            : 'Let the Mac sleep normally (running sessions stop when it does)'
        }
      >
        {awake ? '☀ Awake' : '☾ Sleeps'}
      </button>
      <span className="count">
        {count} session{count === 1 ? '' : 's'}
      </span>
      <select
        className="theme-select"
        value={themeId}
        onChange={(e) => setTheme(e.target.value)}
        title="Theme"
      >
        {THEMES.map((t) => (
          <option key={t.id} value={t.id}>
            {t.label}
          </option>
        ))}
      </select>
    </div>
  )
}
