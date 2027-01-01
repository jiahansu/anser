/** How the tile of a group, or of an agent with an icon, looks: the drawings and the colours behind the codes of `GROUP_ICONS` and `GROUP_COLORS`. No text. */
import type { AgentLook, GroupColor, GroupIcon, GroupOut } from '../api/types.ts'

export type GroupLook = Pick<GroupOut, 'name' | 'icon' | 'color'> & Partial<Pick<GroupOut, 'picture'>>

/** Among the icons of the picker: a picture of its own. The hub knows no such icon. */
export const OWN = 'own-picture'
/** The look that a choice of the picker stands for. */
export const wearing = (name: string, icon: string | null, color: string, picture: string | null): GroupLook =>
  icon === OWN ? { name, icon: null, color, picture } : { name, icon, color, picture: null }

/** The same of an agent: without an icon the mark of its CLI. */
export const worn = (icon: string | null, color: string, picture: string | null): AgentLook => ({
  icon: icon === OWN ? null : icon,
  color,
  picture: icon === OWN ? picture : null,
})

/** Drawn for this app on the grid of `AppIcon.vue`: 24 x 24, one path, line only. No lock, key, shield, crown, robot, bell, tick,
    pause or question mark: those say something about a group or an agent elsewhere on the page, or promise what no group has. */
const PATHS: Record<GroupIcon, string> = {
  code: 'M8 7l-5 5 5 5M16 7l5 5-5 5M13.5 5l-3 14',
  terminal: 'M3.5 5h17v14h-17zM7.5 9.5L10 12l-2.5 2.5M12.5 14.5H16.5',
  branch: 'M7 3.5a2 2 0 1 0 0 4 2 2 0 0 0 0-4M7 16.5a2 2 0 1 0 0 4 2 2 0 0 0 0-4M17 5.5a2 2 0 1 0 0 4 2 2 0 0 0 0-4M7 7.5v9M17 9.5c0 4.5-10 2.5-10 7',
  bug: 'M12 8.5a4.5 4.5 0 0 0-4.5 4.5v2.5a4.5 4.5 0 0 0 9 0V13A4.5 4.5 0 0 0 12 8.5M12 12.5V20M9 9.4V8a3 3 0 0 1 6 0v1.4M7.5 14H3.5M20.5 14h-4M7.8 11L4.8 8.5M16.2 11l3-2.5M8 17.5l-3 2.3M16 17.5l3 2.3',
  flask: 'M9 4h6M10.5 4v5.5L5.2 18a1.3 1.3 0 0 0 1.1 2h11.4a1.3 1.3 0 0 0 1.1-2l-5.3-8.5V4M8 14.5h8',
  wrench: 'M19.7 7.7a4.9 4.9 0 0 1-6.5 5.7l-5.9 5.9a1.85 1.85 0 0 1-2.6-2.6l5.9-5.9a4.9 4.9 0 0 1 5.7-6.5L13.5 7.1l.5 2.9 2.9.5z',
  chip: 'M7 7h10v10H7zM10.5 10.5h3v3h-3zM10 7V3.5M14 7V3.5M10 20.5V17M14 20.5V17M7 10H3.5M7 14H3.5M20.5 10H17M20.5 14H17',
  server: 'M4 4.5h16v6H4zM4 13.5h16v6H4zM7.7 7.5v.01M7.7 16.5v.01M12.5 7.5h4M12.5 16.5h4',
  database: 'M12 4c-4 0-7 1.1-7 2.5S8 9 12 9s7-1.1 7-2.5S16 4 12 4M5 6.5v11C5 18.9 8 20 12 20s7-1.1 7-2.5v-11M5 12c0 1.4 3 2.5 7 2.5s7-1.1 7-2.5',
  cloud: 'M7.5 18.5a4.2 4.2 0 0 1-.7-8.3 5.7 5.7 0 0 1 11 1.1 3.65 3.65 0 0 1-.5 7.2z',
  globe: 'M12 4a8 8 0 1 0 0 16 8 8 0 0 0 0-16M4 12h16M12 4c2.4 2.2 3.6 4.9 3.6 8S14.4 17.8 12 20c-2.4-2.2-3.6-4.9-3.6-8S9.6 6.2 12 4',
  screen: 'M3.5 4.5h17v11.5h-17zM12 16v3.5M8 19.5h8',
  rocket: 'M12 3c3 2.2 4.3 5 4.3 8.5L15 16H9l-1.3-4.5C7.7 8 9 5.2 12 3M12 8.4a1.4 1.4 0 1 0 0 2.8 1.4 1.4 0 0 0 0-2.8M7.7 11.5L5 14.2V18l4-2M16.3 11.5L19 14.2V18l-4-2M12 18.8V21',
  box: 'M12 3.5l7.5 4v9l-7.5 4-7.5-4v-9zM4.5 7.5l7.5 4 7.5-4M12 11.5v9',
  loop: 'M4.5 11A7.6 7.6 0 0 1 18 7.5l1.5 2M19.5 5v4.5H15M19.5 13A7.6 7.6 0 0 1 6 16.5l-1.5-2M4.5 19v-4.5H9',
  bolt: 'M13.5 3.5L5.5 13.5h6l-1 7 8-10h-6z',
  moon: 'M19.5 14.3A8 8 0 1 1 9.7 4.5a6.5 6.5 0 0 0 9.8 9.8',
  bar_chart: 'M4 4v16h16M8.5 16v-4M12.7 16V7.5M17 16v-6',
  bulb: 'M9.5 17.5h5M10.5 20.5h3M12 3.5a5.7 5.7 0 0 0-3.6 10.1c.8.7 1.1 1.3 1.1 2.2v1.7h5v-1.7c0-.9.3-1.5 1.1-2.2A5.7 5.7 0 0 0 12 3.5',
  book: 'M12 7.5c-2-1.7-4.5-2.3-8.5-2.3v12.5c4 0 6.5.6 8.5 2.3 2-1.7 4.5-2.3 8.5-2.3V5.2c-4 0-6.5.6-8.5 2.3zM12 7.5V20',
  pen: 'M4.5 19.5l1.2-4.7L16 4.5l3.5 3.5L9.2 18.3zM13.3 7.2l3.5 3.5',
  palette: 'M12 4a8 8 0 0 0 0 16c1.6 0 2-1.1 1.5-2.3-.7-1.7.3-2.9 2-2.9h1.9c1.6 0 2.6-1.1 2.6-2.9C20 7.4 16.4 4 12 4M7.8 12v.01M10 8.2v.01M14.5 8.2v.01',
  video: 'M3.5 7H15v10H3.5zM15 11l5.5-3.2v8.4L15 13',
  megaphone: 'M4.5 10v4H8l8.5 4.5v-13L8 10zM8.5 14.5V19h3v-2.8M20 10.2v3.6',
  calendar: 'M4.5 6h15v14h-15zM4.5 10.5h15M8.7 3.5V8M15.3 3.5V8',
  briefcase: 'M3.5 8.5h17V19h-17zM8.7 8.5V5h6.6v3.5M3.5 13h17M12 12v2.2',
  building: 'M5.5 20V4h9v16M14.5 10H19v10M3 20h18M8.6 8h2.8M8.6 12h2.8M8.6 16h2.8',
  flag: 'M6 20.5v-17M6 4.5h12.5L15.7 9l2.8 4.5H6',
}

/** Tile, what stands on it, and a frame for the one tile that is as white as the list. Tokens of the approved palette
    only: a colour that shipped cannot be taken back. No gold: on this page it says that something waits for you. */
const TILES: Record<GroupColor, { tile: string; ink: string; frame?: string }> = {
  slate: { tile: 'var(--tile)', ink: 'var(--navy)' },
  graphite: { tile: 'var(--muted)', ink: 'var(--white)' },
  navy: { tile: 'var(--navy-raised)', ink: 'var(--white)' },
  white: { tile: 'var(--white)', ink: 'var(--navy)', frame: 'var(--edge)' },
}

/** Undefined for the letters, and for an icon of a later version: the letters stand there, too. */
export const iconPath = (icon: string | null): string | undefined => (icon && Object.hasOwn(PATHS, icon) ? PATHS[icon as GroupIcon] : undefined)
export const tileOf = (color: string) => (Object.hasOwn(TILES, color) ? TILES[color as GroupColor] : TILES.slate)
/** The same three as a style, for a tile and for a swatch of the picker. */
export function tileStyle(color: string) {
  const { tile, ink, frame } = tileOf(color)
  return { background: tile, color: ink, ...(frame ? { boxShadow: `inset 0 0 0 1.5px ${frame}` } : {}) }
}
