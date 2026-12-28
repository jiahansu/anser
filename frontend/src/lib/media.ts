/** Videos and sounds that somebody sent, for `MediaPlayer.vue`. */
import { ApiError, refusal } from '../api/client.ts'
import { playUrl } from '../api/index.ts'
import type { Playable } from '../api/types.ts'

export const isVideo = ({ type }: Playable) => type.startsWith('video/')

/** False: it cannot. True: it may; what it makes of the bytes shows when it plays. Of an MP4 the codecs are asked for,
    since HEVC plays on some machines and not on others. */
export function canPlay(media: Playable): boolean {
  // Chrome plays QuickTime files and denies it: inside they are MP4.
  return document.createElement(isVideo(media) ? 'video' : 'audio').canPlayType(media.type.replace('video/quicktime', 'video/mp4')) !== ''
}

/** A player says the same for a file it does not understand and for one it did not get. The hub's refusal; null: it would
    have come. */
export async function refused(fid: string): Promise<ApiError | null> {
  try {
    const answer = await fetch(playUrl(fid), { credentials: 'same-origin', headers: { Range: 'bytes=0-0' } })
    const body = await answer.text()
    return answer.ok ? null : refusal(answer.status, body)
  } catch {
    return new ApiError(0, 'NETWORK', '')
  }
}

let heard: HTMLMediaElement | undefined
/** One at a time: the one before is paused. */
export function hearOnly(player: HTMLMediaElement): void {
  if (heard !== player) heard?.pause()
  heard = player
}

/** Before it leaves the page: ends its request and frees what it holds. */
export function release(player: HTMLMediaElement | undefined): void {
  if (!player) return
  if (heard === player) heard = undefined
  player.pause()
  player.removeAttribute('src')
  player.load()
}
