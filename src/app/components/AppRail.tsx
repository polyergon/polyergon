'use client'

// Feather-style 24×24 stroke icons for the rail
const ICONS: Record<string, string> = {
  live: 'M3 5a1 1 0 0 1 1-1h16a1 1 0 0 1 1 1v14a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1zM7 9l3 3-3 3M13 15h4',
  history: 'M3 12a9 9 0 1 0 3-6.7L3 8M3 3v5h5M12 7v5l3 2',
  prs: 'M6 3v12M18 9v12M6 21a3 3 0 1 0 0-6 3 3 0 0 0 0 6zM18 9a3 3 0 1 0 0-6 3 3 0 0 0 0 6zM6 15c0-4 12-2 12-6',
  agents: 'M3 13h5l2 3h4l2-3h5M5 5h14l2 8v6H3v-6z',
  board: 'M4 4h5v16H4zM10 4h5v10h-5zM16 4h4v7h-4z',
  factory: 'M3 21V10l6 4V10l6 4V6h6v15zM7 17h2M12 17h2M17 17h2',
  automations: 'M13 2 4 14h7l-1 8 9-12h-7z',
  meetings: 'M9 6a3 3 0 0 1 6 0v5a3 3 0 0 1-6 0zM5 11a7 7 0 0 0 14 0M12 18v3',
  notes: 'M5 4h11l3 3v13H5zM9 10h6M9 14h6',
  skills: 'M12 3l2.6 5.3 5.9.9-4.3 4.1 1 5.8L12 16.3 6.8 19.1l1-5.8L3.5 9.2l5.9-.9z',
  usage: 'M4 20V10M10 20V4M16 20v-7M22 20H2',
  slack: 'M4 9h16M4 15h16M10 3 8 21M16 3l-2 18',
  settings: 'M12 15a3 3 0 1 0 0-6 3 3 0 0 0 0 6zM12 2v3M12 19v3M4.2 4.2l2.1 2.1M17.7 17.7l2.1 2.1M2 12h3M19 12h3M4.2 19.8l2.1-2.1M17.7 6.3l2.1-2.1',
}

export interface RailItem {
  id: string
  label: string
  onClick: () => void
  badge?: number
  badgeTone?: 'amber' | 'red' | 'gray'
  dot?: boolean // pulsing red dot (recording)
  bottom?: boolean
}

// Slack-style icon column: one button per area, badges for what needs you.
export function AppRail({ items, active, onHome }: { items: RailItem[]; active: string; onHome: () => void }) {
  const btn = (it: RailItem) => (
    <button key={it.id} onClick={it.onClick} title={it.label} aria-label={it.label}
      aria-current={active === it.id ? 'page' : undefined}
      className={`group relative w-10 h-10 rounded-lg grid place-items-center transition-colors ${
        active === it.id ? 'bg-blue-500/15 text-white' : 'text-gray-500 hover:text-gray-200 hover:bg-white/5'}`}>
      {active === it.id && <span className="absolute -left-2 top-2 bottom-2 w-[3px] rounded bg-blue-500" />}
      {it.id === 'record'
        ? <span className="w-5 h-5 rounded-full border-[1.7px] border-current grid place-items-center"><span className="w-2 h-2 rounded-full bg-red-500" /></span>
        : <svg viewBox="0 0 24 24" className="w-5 h-5" fill="none" stroke="currentColor" strokeWidth={1.7} strokeLinecap="round" strokeLinejoin="round"><path d={ICONS[it.id]} /></svg>}
      {!!it.badge && (
        <span className={`absolute top-0.5 right-0.5 min-w-[16px] h-4 px-1 rounded-full text-[10px] font-semibold leading-4 text-center ${
          it.badgeTone === 'red' ? 'bg-red-500 text-white' : it.badgeTone === 'gray' ? 'bg-gray-700 text-gray-200' : 'bg-amber-400 text-black'}`}>{it.badge}</span>
      )}
      {it.dot && <span className="absolute top-1.5 right-1.5 w-2 h-2 rounded-full bg-red-500 animate-pulse" />}
      <span className="pointer-events-none absolute left-12 z-50 whitespace-nowrap rounded bg-black px-2 py-1 text-xs text-white opacity-0 group-hover:opacity-100 transition-opacity">{it.label}</span>
    </button>
  )
  return (
    <nav className="w-14 flex-shrink-0 h-screen bg-[#090c12] border-r border-gray-800/60 flex flex-col items-center gap-1 py-3">
      <button onClick={onHome} title="Home" aria-label="Home"
        className="w-9 h-9 mb-2 rounded-lg bg-gradient-to-br from-blue-500 to-violet-600 text-white font-bold text-sm grid place-items-center hover:brightness-110">P</button>
      {items.filter(i => !i.bottom).map(btn)}
      <div className="flex-1" />
      {items.filter(i => i.bottom).map(btn)}
    </nav>
  )
}
