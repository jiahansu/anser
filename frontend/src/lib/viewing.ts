/** How large a picture is drawn when it is looked at (`PictureDialog.vue`), in parts of its own size: 1 = a pixel of it is one of
    the page. */
import type { Size } from './cutting.ts'

/** A small one grows no further by itself: it would blur. */
const MOST = 2

/** A whole page: fitted into the window it would be a strip. */
export const isTall = ({ width, height }: Size): boolean => height > 2.5 * width

/** As large as it goes without scrolling; a whole page as wide as the window. */
export function fitted(size: Size, room: Size): number {
  const across = room.width / size.width
  return Math.min(MOST, isTall(size) ? across : Math.min(across, room.height / size.height))
}
/** What one press makes of it: its own size, or twice as large where that is hardly more. */
export const closer = (fit: number): number => (fit < 1 / 1.5 ? 1 : 2 * fit)
/** What two fingers can make of it. `null`: no larger than it is by itself. */
export const pinched = (fit: number, asked: number): number | null => (asked <= fit ? null : Math.min(asked, Math.max(MOST, 4 * fit)))
/** In whole pixels of the page, and never one more than there is room for. */
export const drawnAt = (size: Size, scale: number): Size => ({ width: Math.max(1, Math.floor(size.width * scale + 0.01)), height: Math.max(1, Math.floor(size.height * scale + 0.01)) })
