import { useLayoutEffect, useRef, useState } from 'react'
import type { QueryResult } from '../../../shared/db'

const ROW_H = 22 // must match .rg-row height in styles.css
const OVERSCAN = 12 // rows rendered beyond the viewport, so scrolling isn't blank

/**
 * Results table with windowed rendering.
 *
 * A capped result is still 10,000 rows × N columns; putting all of that in the DOM
 * stalls the renderer and every other session's terminal along with it (they share
 * one process). So only the visible slice plus a small overscan is mounted, with
 * spacer rows standing in for the rest to keep the scrollbar honest.
 */
export function ResultGrid({ result }: { result: QueryResult }): JSX.Element {
  const hostRef = useRef<HTMLDivElement>(null)
  const [range, setRange] = useState({ start: 0, end: 60 })

  const recompute = (): void => {
    const el = hostRef.current
    if (!el) return
    const start = Math.max(0, Math.floor(el.scrollTop / ROW_H) - OVERSCAN)
    const visible = Math.ceil(el.clientHeight / ROW_H) + OVERSCAN * 2
    setRange({ start, end: Math.min(result.rows.length, start + visible) })
  }

  // Recompute on mount, on resize, and whenever a new result lands (a fresh
  // result must reset the window or we'd render a slice past its end).
  useLayoutEffect(() => {
    const el = hostRef.current
    if (!el) return
    el.scrollTop = 0
    recompute()
    const ro = new ResizeObserver(recompute)
    ro.observe(el)
    return () => ro.disconnect()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [result])

  const { columns, rows } = result
  const slice = rows.slice(range.start, range.end)
  const padTop = range.start * ROW_H
  const padBottom = Math.max(0, (rows.length - range.end) * ROW_H)

  return (
    <div className="rg" ref={hostRef} onScroll={recompute}>
      <table className="rg-table">
        <thead>
          <tr>
            <th className="rg-gutter" />
            {columns.map((c, i) => (
              <th key={`${c.name}-${i}`} title={`${c.name} · ${c.type}`}>
                <span className="rg-col-name">{c.name}</span>
                <span className="rg-col-type">{c.type}</span>
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {padTop > 0 && (
            <tr style={{ height: padTop }}>
              <td colSpan={columns.length + 1} />
            </tr>
          )}
          {slice.map((row, i) => (
            <tr className="rg-row" key={range.start + i}>
              <td className="rg-gutter">{range.start + i + 1}</td>
              {row.map((cell, j) => (
                <td key={j} className={cell === null ? 'rg-null' : undefined}>
                  {cell === null ? 'NULL' : String(cell)}
                </td>
              ))}
            </tr>
          ))}
          {padBottom > 0 && (
            <tr style={{ height: padBottom }}>
              <td colSpan={columns.length + 1} />
            </tr>
          )}
        </tbody>
      </table>
    </div>
  )
}
