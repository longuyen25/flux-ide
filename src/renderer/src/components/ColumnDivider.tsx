import { useDeck, MIN_COL_WIDTH } from '../store'

/**
 * Draggable divider between two columns. Redistributes flex weight between the
 * pair while keeping their sum constant — so the columns always fill the window
 * (equal by default) yet the ratio between neighbors is adjustable.
 */
export function ColumnDivider({ leftId, rightId }: { leftId: string; rightId: string }): JSX.Element {
  function onPointerDown(e: React.PointerEvent<HTMLDivElement>): void {
    e.preventDefault()
    const leftEl = document.querySelector<HTMLElement>(`[data-col-id="${leftId}"]`)
    const rightEl = document.querySelector<HTMLElement>(`[data-col-id="${rightId}"]`)
    if (!leftEl || !rightEl) return

    const startX = e.clientX
    const leftPx0 = leftEl.offsetWidth
    const pairPx = leftPx0 + rightEl.offsetWidth
    const { sessions } = useDeck.getState()
    const wl0 = sessions.find((s) => s.id === leftId)?.flexGrow ?? 1
    const wr0 = sessions.find((s) => s.id === rightId)?.flexGrow ?? 1
    const pairSum = wl0 + wr0

    document.body.style.cursor = 'col-resize'

    const onMove = (ev: PointerEvent): void => {
      let leftPx = leftPx0 + (ev.clientX - startX)
      // Keep both neighbors usable; if there's no room, do nothing.
      if (pairPx < 2 * MIN_COL_WIDTH) return
      leftPx = Math.max(MIN_COL_WIDTH, Math.min(pairPx - MIN_COL_WIDTH, leftPx))
      const wl = (pairSum * leftPx) / pairPx
      useDeck.getState().setFlexPair(leftId, wl, rightId, pairSum - wl)
    }
    const onUp = (): void => {
      window.removeEventListener('pointermove', onMove)
      window.removeEventListener('pointerup', onUp)
      document.body.style.cursor = ''
    }
    window.addEventListener('pointermove', onMove)
    window.addEventListener('pointerup', onUp)
  }

  return (
    <div
      className="col-divider"
      onPointerDown={onPointerDown}
      onDoubleClick={() => useDeck.getState().equalizeColumns()}
      title="Drag to resize · double-click to reset columns to equal width"
    />
  )
}
