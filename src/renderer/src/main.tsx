import React from 'react'
import ReactDOM from 'react-dom/client'
import App from './App'
// Monaco (monacoSetup) is intentionally NOT imported here — it's a ~7.5MB graph
// pulled in on demand by the lazily-loaded EditorView, so launching straight
// into terminals never pays for it.
import '@xterm/xterm/css/xterm.css'
import './styles.css'

ReactDOM.createRoot(document.getElementById('root')!).render(
  <React.StrictMode>
    <App />
  </React.StrictMode>
)
