import { useRef } from 'react'

/**
 * A thin bar you drag to resize the element before it.
 *
 * `axis: 'x'` (default) is a vertical bar dragged left/right, sizing the element
 * to its left; `axis: 'y'` is a horizontal bar dragged up/down, sizing the element
 * above it. `getSize` reads the current size along that axis at drag start;
 * `onResize` receives the new size on every move. Uses pointer capture so the drag
 * survives fast motion and the pointer leaving the bar.
 */
export function Resizer({
  getSize,
  onResize,
  axis = 'x',
  className = ''
}: {
  getSize: () => number
  onResize: (size: number) => void
  axis?: 'x' | 'y'
  className?: string
}): JSX.Element {
  const drag = useRef<{ start: number; startSize: number } | null>(null)
  const pos = (e: React.PointerEvent<HTMLDivElement>): number =>
    axis === 'x' ? e.clientX : e.clientY

  function onPointerDown(e: React.PointerEvent<HTMLDivElement>): void {
    e.preventDefault()
    drag.current = { start: pos(e), startSize: getSize() }
    e.currentTarget.setPointerCapture(e.pointerId)
    document.body.style.cursor = axis === 'x' ? 'col-resize' : 'row-resize'
  }

  function onPointerMove(e: React.PointerEvent<HTMLDivElement>): void {
    if (!drag.current) return
    onResize(drag.current.startSize + (pos(e) - drag.current.start))
  }

  function onPointerUp(e: React.PointerEvent<HTMLDivElement>): void {
    drag.current = null
    e.currentTarget.releasePointerCapture(e.pointerId)
    document.body.style.cursor = ''
  }

  return (
    <div
      className={`resizer resizer-${axis} ${className}`}
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={onPointerUp}
    />
  )
}
