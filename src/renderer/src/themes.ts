// Theme palettes. Everything except `glass` is flat + opaque = cheap to render
// (no backdrop-filter blur, no window vibrancy, opaque terminal). `glass` is the
// pretty-but-power-hungry option, gated behind an explicit choice.

export interface Theme {
  id: string
  label: string
  glass?: boolean // enable macOS vibrancy + panel blur (expensive)
  vars: Record<string, string> // CSS custom properties applied to <html>
  term: { background: string; foreground: string; cursor: string }
}

const flat = (
  id: string,
  label: string,
  c: {
    bg: string
    bg2: string
    bg3: string
    border: string
    fg: string
    dim: string
    accent: string
    accentHi: string
    branch: string
  }
): Theme => ({
  id,
  label,
  vars: {
    '--bg': c.bg,
    '--app-bg': c.bg,
    '--bg-2': c.bg2,
    '--bg-3': c.bg3,
    '--border': c.border,
    '--fg': c.fg,
    '--fg-dim': c.dim,
    '--accent': c.accent,
    '--accent-hi': c.accentHi,
    '--on-accent': c.bg, // text on accent-filled buttons
    '--branch': c.branch,
    '--blur': 'none'
  },
  term: { background: c.bg, foreground: c.fg, cursor: c.fg }
})

export const THEMES: Theme[] = [
  flat('tokyo-night', 'Tokyo Night', {
    bg: '#1a1b26',
    bg2: '#1f2335',
    bg3: '#292e42',
    border: '#2b3050',
    fg: '#c0caf5',
    dim: '#8a93bd',
    accent: '#7aa2f7',
    accentHi: '#9eb8ff',
    branch: '#9ece6a'
  }),
  flat('catppuccin', 'Catppuccin Mocha', {
    bg: '#1e1e2e',
    bg2: '#181825',
    bg3: '#313244',
    border: '#313244',
    fg: '#cdd6f4',
    dim: '#7f849c',
    accent: '#89b4fa',
    accentHi: '#b4befe',
    branch: '#a6e3a1'
  }),
  flat('nord', 'Nord', {
    bg: '#2e3440',
    bg2: '#2b303b',
    bg3: '#3b4252',
    border: '#3b4252',
    fg: '#d8dee9',
    dim: '#9aa6bd',
    accent: '#88c0d0',
    accentHi: '#8fbcbb',
    branch: '#a3be8c'
  }),
  flat('gruvbox', 'Gruvbox Dark', {
    bg: '#282828',
    bg2: '#1d2021',
    bg3: '#3c3836',
    border: '#3c3836',
    fg: '#ebdbb2',
    dim: '#a89984',
    accent: '#83a598',
    accentHi: '#8ec07c',
    branch: '#b8bb26'
  }),
  flat('github-light', 'GitHub Light', {
    bg: '#ffffff',
    bg2: '#f6f8fa',
    bg3: '#eaeef2',
    border: '#d0d7de',
    fg: '#1f2328',
    dim: '#656d76',
    accent: '#0969da',
    accentHi: '#0969da',
    branch: '#1a7f37'
  }),
  {
    id: 'glass',
    label: 'Glass (heavy)',
    glass: true,
    vars: {
      '--bg': 'transparent',
      '--app-bg': 'rgba(22, 22, 26, 0.22)',
      '--bg-2': 'rgba(44, 44, 50, 0.45)',
      '--bg-3': 'rgba(120, 120, 130, 0.18)',
      '--border': 'rgba(255, 255, 255, 0.09)',
      '--fg': '#eaeaea',
      '--fg-dim': '#a6a6ad',
      '--accent': '#0e639c',
      '--accent-hi': '#2a8fd4',
      '--on-accent': '#ffffff',
      '--branch': '#5fd6bb',
      '--blur': 'saturate(1.5) blur(22px)'
    },
    term: { background: '#1c1c20', foreground: '#eaeaea', cursor: '#eaeaea' }
  },
]

export const DEFAULT_THEME = 'tokyo-night'

export function getTheme(id: string): Theme {
  return THEMES.find((t) => t.id === id) ?? THEMES[0]
}
