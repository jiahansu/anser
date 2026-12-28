/** What a group may wear: every id of the shared lists has a drawing of its own and a name of its own in each language. */
import { expect, test } from 'vitest'
import { GROUP_COLORS, GROUP_ICONS } from '../../src/api/types.ts'
import { iconPath, OWN, tileOf, wearing } from '../../src/lib/groupLook.ts'
import en from '../../src/locales/en/groupIcon.json'
import zh from '../../src/locales/zh-TW/groupIcon.json'

test('every icon has a drawing, every colour a tile, each its own', () => {
  expect(new Set(GROUP_ICONS.map(iconPath)).size).toBe(GROUP_ICONS.length)
  expect(GROUP_ICONS.filter((id) => !iconPath(id))).toEqual([])
  expect(new Set(GROUP_COLORS.map((id) => tileOf(id).tile)).size).toBe(GROUP_COLORS.length)
})

test.each([['zh-TW', zh], ['en', en]])('%s names every one, and nothing else', (_, { groupIcon }) => {
  expect(Object.keys(groupIcon.icon)).toEqual([...GROUP_ICONS])
  expect(Object.keys(groupIcon.colors)).toEqual([...GROUP_COLORS])
  expect(new Set(Object.values(groupIcon.icon)).size).toBe(GROUP_ICONS.length)
})

test('what this version does not know: the letters on the plain tile', () => {
  for (const id of ['whale', 'constructor', '', null]) expect(iconPath(id)).toBeUndefined()
  for (const id of ['ultraviolet', 'constructor', '']) expect(tileOf(id)).toBe(tileOf('slate'))
})

test('a choice of the picker becomes a look: the own picture has the letters behind it, everything else has no picture', () => {
  expect(wearing('Alpha', OWN, 'navy', '/x')).toEqual({ name: 'Alpha', icon: null, color: 'navy', picture: '/x' })
  expect(wearing('Alpha', 'moon', 'navy', '/x')).toEqual({ name: 'Alpha', icon: 'moon', color: 'navy', picture: null })
  expect(iconPath(OWN)).toBeUndefined()
  expect(GROUP_ICONS as readonly string[]).not.toContain(OWN)
})
