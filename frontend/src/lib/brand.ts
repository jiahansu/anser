import type { Brand } from '../api/types.ts'
import { t } from '../i18n/index.ts'
import antigravity from '../assets/brands/antigravity.svg?raw'
import claudecode from '../assets/brands/claudecode.svg?raw'
import codex from '../assets/brands/codex.svg?raw'
import cursor from '../assets/brands/cursor.svg?raw'
import geminicli from '../assets/brands/geminicli.svg?raw'
import githubcopilot from '../assets/brands/githubcopilot.svg?raw'
import hermesagent from '../assets/brands/hermesagent.svg?raw'
import opencode from '../assets/brands/opencode.svg?raw'

export interface BrandLook {
  /** A product's name as it is; for `other` the page's own words, in the language in use. */
  label: string
  /** Tile colour; the mark is white on it (contrast at least 4.5:1). */
  tile: string
  svg: string
}

const NEUTRAL =
  '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"><path d="M5 6l6 6-6 6M13 18h7"/></svg>'

/** Decorative inside a named tile: drop the file's own title. */
const mark = (svg: string) => svg.replace(/<title>.*?<\/title>/, '').replace(/ (?:width|height|style)="[^"]*"/g, '')

export const BRANDS: Record<Brand, BrandLook> = {
  'claude-code': { label: 'Claude Code', tile: '#9A4527', svg: mark(claudecode) },
  antigravity: { label: 'Antigravity', tile: '#2F5DA8', svg: mark(antigravity) },
  codex: { label: 'Codex', tile: '#2B3546', svg: mark(codex) },
  hermes: { label: 'Hermes', tile: '#6B3F73', svg: mark(hermesagent) },
  gemini: { label: 'Gemini CLI', tile: '#4A4A9C', svg: mark(geminicli) },
  opencode: { label: 'OpenCode', tile: '#4B5563', svg: mark(opencode) },
  cursor: { label: 'Cursor', tile: '#1F2937', svg: mark(cursor) },
  copilot: { label: 'GitHub Copilot', tile: '#1F6F5C', svg: mark(githubcopilot) },
  other: {
    get label() {
      return t('components.brand.other')
    },
    tile: '#5A6B85',
    svg: NEUTRAL,
  },
}

export const brandLook = (brand: Brand | null | undefined): BrandLook => BRANDS[brand ?? 'other'] ?? BRANDS.other
