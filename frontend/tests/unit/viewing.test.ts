import { describe, expect, it } from 'vitest'
import { closer, drawnAt, fitted, isTall, pinched } from '../../src/lib/viewing.ts'

const size = (width: number, height: number) => ({ width, height })
const desktop = size(1440, 850)
const phone = size(390, 790)

describe('how large a picture is drawn', () => {
  it('all of it, as large as it goes', () => {
    expect(drawnAt(size(3200, 800), fitted(size(3200, 800), desktop))).toEqual(size(1440, 360))
    expect(drawnAt(size(3200, 800), fitted(size(3200, 800), phone))).toEqual(size(390, 97))
    expect(drawnAt(size(1000, 1000), fitted(size(1000, 1000), desktop))).toEqual(size(850, 850))
  })
  it('a small one grows, to twice its size', () => {
    expect(fitted(size(240, 180), desktop)).toBe(2)
    expect(fitted(size(240, 180), phone)).toBe(390 / 240)
  })
  it('a whole page is as wide as the window, and no wider than twice itself', () => {
    expect([isTall(size(400, 1000)), isTall(size(400, 1001))]).toEqual([false, true])
    expect(drawnAt(size(1280, 9000), fitted(size(1280, 9000), phone))).toEqual(size(390, 2742))
    expect(drawnAt(size(1280, 9000), fitted(size(1280, 9000), desktop)).width).toBe(1440)
    expect(drawnAt(size(390, 3000), fitted(size(390, 3000), desktop)).width).toBe(780)
  })
  it('a press brings its own size, or twice as much where that is hardly more', () => {
    expect([closer(0.3), closer(0.7), closer(1), closer(2)]).toEqual([1, 1.4, 2, 4])
  })
  it('two fingers stop where it fits, and far inside', () => {
    expect([pinched(0.5, 0.4), pinched(0.5, 0.5), pinched(0.5, 0.8), pinched(0.5, 9), pinched(2, 20)]).toEqual([null, null, 0.8, 2, 8])
  })
  it('is never a pixel wider than the room', () => {
    // A window of a screen at 150 %.
    const room = size(2560 / 1.5, 1420 / 1.5)
    expect(drawnAt(size(3200, 800), fitted(size(3200, 800), room)).width).toBe(1706)
    expect(drawnAt(size(1920, 1065), fitted(size(1920, 1065), room))).toEqual(size(1706, 946))
    for (let width = 300; width < 3000; width += 7) {
      const picture = size(width * 2 + 1, 900)
      const drawn = drawnAt(picture, fitted(picture, size(width, 800)))
      expect(drawn.width <= width && drawn.height <= 800 && (drawn.width > width - 1 || drawn.height > 799 || drawn.width >= 2 * picture.width - 1)).toBe(true)
    }
  })
})
