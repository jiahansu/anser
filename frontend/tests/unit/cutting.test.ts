/** Which square of a picture is taken: the arithmetic behind fingers, wheel, keys and slider (`PictureCutter.vue`). What
    is drawn is looked at in a real browser: tests/e2e/group-picture.spec.ts. */
import { describe, expect, it } from 'vitest'
import { CLOSEST, enlarge, fromSlider, part, push, read, region, settle, toSlider, whole, widest, type Size, type View } from '../../src/lib/cutting.ts'

const WIDE: Size = { width: 1600, height: 800 }
const TALL: Size = { width: 300, height: 1200 }
const SQUARE: Size = { width: 500, height: 500 }

describe('the square', () => {
  it('starts in the middle, as large as the short side', () => {
    expect(whole(WIDE)).toEqual({ x: 800, y: 400, zoom: 1 })
    expect([region(WIDE, whole(WIDE)), region(TALL, whole(TALL))]).toEqual([800, 300])
  })

  it('shows the whole picture at its widest, and never more', () => {
    expect([widest(WIDE), widest(TALL), widest(SQUARE)]).toEqual([0.5, 0.25, 1])
    expect(settle(WIDE, { x: 0, y: 0, zoom: 0.01 })).toEqual({ x: 800, y: 400, zoom: 0.5 })
    expect(region(WIDE, settle(WIDE, { x: 0, y: 0, zoom: 0.01 }))).toBe(1600)
    expect(settle(SQUARE, { x: 0, y: 0, zoom: 99 }).zoom).toBe(CLOSEST)
  })

  it('stops at the edges, and stands in the middle where the picture is smaller than it', () => {
    expect(settle(WIDE, { x: 0, y: 0, zoom: 1 })).toEqual({ x: 400, y: 400, zoom: 1 })
    expect(settle(WIDE, { x: 9999, y: 9999, zoom: 2 })).toEqual({ x: 1400, y: 600, zoom: 2 })
    // Between the two: white above and below, so up and down there is nothing to move.
    expect(settle(WIDE, { x: 0, y: 0, zoom: 0.8 })).toEqual({ x: 500, y: 400, zoom: 0.8 })
  })
})

describe('moving', () => {
  it('follows the finger, in parts of the square', () => {
    const view: View = { x: 800, y: 400, zoom: 2 }
    expect(push(WIDE, view, 0.5, -0.25)).toEqual({ x: 600, y: 500, zoom: 2 })
    expect(push(WIDE, view, 99, 99)).toEqual({ x: 200, y: 200, zoom: 2 })
  })

  it('keeps under the finger what lies there while it grows and shrinks', () => {
    const under = (size: Size, view: View, right: number, down: number) => [view.x + right * region(size, view), view.y + down * region(size, view)]
    for (const [right, down] of [[0, 0], [0.3, -0.2], [-0.5, 0.5]] as const) {
      const view: View = { x: 800, y: 400, zoom: 3 }
      const before = under(WIDE, view, right, down)
      for (const by of [1.4, 0.9]) under(WIDE, enlarge(WIDE, view, by, right, down), right, down).forEach((value, at) => expect(value).toBeCloseTo(before[at]!, 6))
    }
    // At the end of the way nothing shifts either.
    const closest: View = { x: 700, y: 300, zoom: CLOSEST }
    expect(enlarge(WIDE, closest, 2, 0.4, 0.4)).toEqual(closest)
  })
})

it('says which part of the picture is in the square', () => {
  const at = (size: Size, x: number, y: number, zoom: number) => part(size, settle(size, { x, y, zoom }))
  expect([at(WIDE, 0, 0, 0.5), at(SQUARE, 0, 0, 1), at(WIDE, 800, 400, 1)]).toEqual(['whole', 'whole', 'middle'])
  // Along the short side there is no way to go: only left and right.
  expect([at(WIDE, 0, 0, 1), at(WIDE, 1600, 800, 1), at(TALL, 0, 0, 1), at(TALL, 300, 1200, 1)]).toEqual(['left', 'right', 'top', 'bottom'])
  const [near, far] = [0, 9999]
  expect([at(WIDE, near, near, 4), at(WIDE, far, near, 4), at(WIDE, near, far, 4), at(WIDE, far, far, 4)]).toEqual(['top_left', 'top_right', 'bottom_left', 'bottom_right'])
  expect([at(WIDE, 800, near, 4), at(WIDE, 800, far, 4), at(WIDE, near, 400, 4), at(WIDE, 800, 400, 4)]).toEqual(['top', 'bottom', 'left', 'middle'])
})

it('the slider goes from the whole picture to the closest, and back to the same place', () => {
  for (const size of [WIDE, TALL, SQUARE]) {
    expect([toSlider(size, widest(size)), Math.round(toSlider(size, CLOSEST))]).toEqual([0, 100])
    for (const value of [0, 12.5, 50, 100]) expect(toSlider(size, fromSlider(size, value))).toBeCloseTo(value, 6)
  }
  expect(fromSlider(SQUARE, 50)).toBeCloseTo(Math.sqrt(CLOSEST), 6)
})

it('does not even try what is no picture of these kinds', async () => {
  for (const type of ['image/svg+xml', 'image/gif', 'application/pdf', 'text/html', 'video/mp4']) expect(await read(new Blob(['x'], { type }))).toBeNull()
})
