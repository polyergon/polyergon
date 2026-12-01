// Font choices from Settings → Appearance. Saved in this browser, like the theme.
export const UI_FONTS = {
  system: { label: 'System', css: "-apple-system, BlinkMacSystemFont, 'Segoe UI', sans-serif" },
  rounded: { label: 'Rounded', css: "ui-rounded, 'SF Pro Rounded', -apple-system, sans-serif" },
  serif: { label: 'Serif', css: 'ui-serif, Georgia, serif' },
  mono: { label: 'Mono', css: 'ui-monospace, Menlo, monospace' },
} as const
export const UI_SIZES = { s: { label: 'Small', px: 14 }, m: { label: 'Medium', px: 16 }, l: { label: 'Large', px: 18 } } as const
export const TERM_FONTS = {
  menlo: { label: 'Menlo', css: 'Menlo, Monaco, "Courier New", monospace' },
  sfmono: { label: 'SF Mono', css: '"SF Mono", ui-monospace, Menlo, monospace' },
  courier: { label: 'Courier', css: '"Courier New", Courier, monospace' },
} as const
export const TERM_SIZES = { s: { label: 'Small', px: 12 }, m: { label: 'Medium', px: 13 }, l: { label: 'Large', px: 15 } } as const

export interface FontPrefs { ui: keyof typeof UI_FONTS; size: keyof typeof UI_SIZES; term: keyof typeof TERM_FONTS; termSize: keyof typeof TERM_SIZES }
export const DEFAULT_FONTS: FontPrefs = { ui: 'system', size: 'm', term: 'menlo', termSize: 'm' }
const KEY = 'polyergon-fonts'
export const FONTS_EVENT = 'polyergon-fonts-changed'

export function readFonts(): FontPrefs {
  try {
    const p = { ...DEFAULT_FONTS, ...JSON.parse(localStorage.getItem(KEY) || '{}') }
    // Drop values from an older or hand-edited entry
    if (!(p.ui in UI_FONTS)) p.ui = DEFAULT_FONTS.ui
    if (!(p.size in UI_SIZES)) p.size = DEFAULT_FONTS.size
    if (!(p.term in TERM_FONTS)) p.term = DEFAULT_FONTS.term
    if (!(p.termSize in TERM_SIZES)) p.termSize = DEFAULT_FONTS.termSize
    return p
  } catch { return DEFAULT_FONTS }
}

export function terminalFont(p = readFonts()) {
  return { fontFamily: TERM_FONTS[p.term].css, fontSize: TERM_SIZES[p.termSize].px }
}

export function saveFonts(p: FontPrefs) {
  try { localStorage.setItem(KEY, JSON.stringify(p)) } catch {}
  const html = document.documentElement
  html.style.setProperty('--ui-font', UI_FONTS[p.ui].css)
  html.style.fontSize = `${UI_SIZES[p.size].px}px`
  window.dispatchEvent(new Event(FONTS_EVENT))
}

// Runs before paint (layout.tsx) so the page doesn't flash the default font.
export const FONTS_SCRIPT = `try{var f=JSON.parse(localStorage.getItem('${KEY}')||'{}'),u=${JSON.stringify(Object.fromEntries(Object.entries(UI_FONTS).map(([k, v]) => [k, v.css])))},s=${JSON.stringify(Object.fromEntries(Object.entries(UI_SIZES).map(([k, v]) => [k, v.px])))},h=document.documentElement;if(u[f.ui])h.style.setProperty('--ui-font',u[f.ui]);if(s[f.size])h.style.fontSize=s[f.size]+'px'}catch(e){}`
