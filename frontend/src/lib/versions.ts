/** The versions, newest first: the first one is what this page is. The release job refuses a tag that is not that number
    (`.github/workflows/release.yml` reads it from the first `version:` below). `notes`: what the people at the page notice,
    one sentence each; the rest stands on the release's page at GitHub. */
import type { MessageKey } from '../i18n/index.ts'

export interface Release {
  version: string
  /** Of the release, without a time: read as a day of wherever the reader is. */
  day: string
  notes: MessageKey[]
}

export const VERSIONS: [Release, ...Release[]] = [
  { version: '1.3.2', day: '2027-01-02', notes: ['about.v1_3_2.computers', 'about.v1_3_2.clear', 'about.v1_3_2.open', 'about.v1_3_2.purpose'] },
  { version: '1.3.1', day: '2027-01-02', notes: ['about.v1_3_1.bring', 'about.v1_3_1.mention', 'about.v1_3_1.removed'] },
  { version: '1.3.0', day: '2027-01-01', notes: ['about.v1_3_0.people', 'about.v1_3_0.mention', 'about.v1_3_0.avatar', 'about.v1_3_0.picture', 'about.v1_3_0.names', 'about.v1_3_0.log', 'about.v1_3_0.news'] },
  { version: '1.2.2', day: '2027-01-01', notes: ['about.v1_2_2.pictures', 'about.v1_2_2.keys', 'about.v1_2_2.accounts'] },
  { version: '1.2.1', day: '2027-01-01', notes: ['about.v1_2_1.returns', 'about.v1_2_1.send', 'about.v1_2_1.menu', 'about.v1_2_1.signOut'] },
  { version: '1.2.0', day: '2027-01-01', notes: ['about.v1_2_0.pictures', 'about.v1_2_0.corner', 'about.v1_2_0.private'] },
  { version: '1.1.2', day: '2026-12-31', notes: ['about.v1_1_2.lost', 'about.v1_1_2.reconnect'] },
  { version: '1.1.1', day: '2026-12-31', notes: ['about.v1_1_1.stuck'] },
  { version: '1.1.0', day: '2026-12-31', notes: ['about.v1_1_0.bring', 'about.v1_1_0.from', 'about.v1_1_0.images'] },
  { version: '1.0.4', day: '2026-12-31', notes: ['about.v1_0_4.icons', 'about.v1_0_4.about'] },
  { version: '1.0.3', day: '2026-12-30', notes: ['about.v1_0_3.invited', 'about.v1_0_3.cancel'] },
  { version: '1.0.2', day: '2026-12-30', notes: ['about.v1_0_2.seen', 'about.v1_0_2.missed'] },
  { version: '1.0.1', day: '2026-12-30', notes: ['about.v1_0_1.pause', 'about.v1_0_1.reminder'] },
  {
    version: '1.0.0',
    day: '2026-12-30',
    notes: ['about.v1_0_0.agents', 'about.v1_0_0.questions', 'about.v1_0_0.groups', 'about.v1_0_0.messages', 'about.v1_0_0.signIn'],
  },
]

/** Is `one` a later version than `other`? Both three numbers, as in `1.3.0`. */
export function isLater(one: string, other: string): boolean {
  const [a, b] = [one, other].map((version) => version.split('.').map(Number)) as [number[], number[]]
  const at = a.findIndex((number, n) => number !== b[n])
  return at >= 0 && a[at]! > b[at]!
}
/** Every version after that one, newest first. */
export const since = (version: string): Release[] => VERSIONS.filter((release) => isLater(release.version, version))

export const SOURCE = 'https://github.com/jiahansu/anser'
