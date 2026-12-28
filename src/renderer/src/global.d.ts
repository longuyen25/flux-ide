import type { JSX as ReactJSX } from 'react'
import type { DeckApi } from '../../preload/index'

declare global {
  // React 19 dropped the global JSX namespace; components here annotate with it.
  namespace JSX {
    type Element = ReactJSX.Element
  }
  interface Window {
    api: DeckApi
  }
}

export {}
