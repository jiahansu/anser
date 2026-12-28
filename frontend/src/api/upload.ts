/** The bytes of an attached file to its upload link. XMLHttpRequest: `fetch` does not say how far an upload is. */
import { ApiError, refusal } from './client.ts'

/** No byte moved for so long: given up, as after a lost connection. */
const STALLED_MS = 60_000

/** Resolves when the hub holds the file. Rejects with an `ApiError`; `ABORTED` after `signal`, `UNREADABLE` when this
    device no longer gives the file's bytes. */
export function putFile(url: string, file: File, onProgress: (bytes: number) => void, signal: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    const request = new XMLHttpRequest()
    let timer: ReturnType<typeof setTimeout> | undefined
    const wait = () => {
      clearTimeout(timer)
      timer = setTimeout(() => request.abort(), STALLED_MS)
    }
    const stop = () => request.abort()
    const lost = async () => {
      if (signal.aborted) return reject(new ApiError(0, 'ABORTED', ''))
      // Moved, changed or a folder: no network was at fault.
      const readable = await file.slice(0, 1).arrayBuffer().then(() => true, () => false)
      reject(new ApiError(0, readable ? 'NETWORK' : 'UNREADABLE', ''))
    }
    request.upload.onprogress = (event) => {
      wait()
      onProgress(event.loaded)
    }
    request.onload = () => (request.status === 201 ? resolve() : reject(refusal(request.status, request.responseText)))
    request.onerror = request.onabort = () => void lost()
    request.onloadend = () => {
      clearTimeout(timer)
      signal.removeEventListener('abort', stop)
    }
    request.open('PUT', url)
    // The hub finds out by itself what it is; the browser's guess stays here.
    request.setRequestHeader('Content-Type', 'application/octet-stream')
    signal.addEventListener('abort', stop)
    if (signal.aborted) return void lost()
    wait()
    request.send(file)
  })
}
