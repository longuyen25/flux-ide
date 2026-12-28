import { useEffect, useSyncExternalStore } from 'react'

/**
 * Calm mode: decorative motion stops when it can't be worth the battery.
 *
 * Off (calm) when ANY of:
 *  - the laptop is on battery,
 *  - Flux is not the front window (you're not looking at it),
 *  - macOS "Reduce motion" is on.
 *
 * Every infinite CSS animation forces the GPU process to redraw the window every
 * frame, and a terminal's blinking cursor does the same twice a second. Across a
 * work day that was ~2/3 of a CPU core, nonstop. Calm mode is published as
 * `html[data-motion='off']` for CSS and as `useMotionOff()` / `motionOff()` for
 * code. The "needs your answer" flash is deliberately NOT tied to it.
 */

const osReduced = matchMedia('(prefers-reduced-motion: reduce)')
let onBattery = false
let focused = document.hasFocus()
let off = compute()
const listeners = new Set<() => void>()

function compute(): boolean {
  return onBattery || !focused || osReduced.matches
}

function update(): void {
  const next = compute()
  if (next === off) return
  off = next
  document.documentElement.dataset.motion = off ? 'off' : 'on'
  listeners.forEach((l) => l())
}

/** Current calm state, for non-React code (timers, schedulers). */
export function motionOff(): boolean {
  return off
}

/** Run cb whenever calm mode turns on or off. Returns an unsubscribe. */
export function onMotionChange(cb: () => void): () => void {
  return subscribe(cb)
}

function subscribe(cb: () => void): () => void {
  listeners.add(cb)
  return () => listeners.delete(cb)
}

export function useMotionOff(): boolean {
  return useSyncExternalStore(subscribe, motionOff)
}

/** Mount once at the app root: wires battery, focus and OS setting into calm mode. */
export function useMotionController(): void {
  useEffect(() => {
    document.documentElement.dataset.motion = off ? 'off' : 'on'
    const onFocus = (): void => {
      focused = true
      update()
    }
    const onBlur = (): void => {
      focused = false
      update()
    }
    window.addEventListener('focus', onFocus)
    window.addEventListener('blur', onBlur)
    osReduced.addEventListener('change', update)
    window.api.power.onBattery().then((b) => {
      onBattery = b
      update()
    })
    const offBattery = window.api.power.onBatteryChanged((b) => {
      onBattery = b
      update()
    })
    return () => {
      window.removeEventListener('focus', onFocus)
      window.removeEventListener('blur', onBlur)
      osReduced.removeEventListener('change', update)
      offBattery()
    }
  }, [])
}
