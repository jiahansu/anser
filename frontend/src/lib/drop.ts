/** Files dragged onto a conversation. Dropped beside it they do nothing: the browser would open them in place of this page. */
import { onBeforeUnmount, onMounted, ref, type Ref } from 'vue'

/** A drag that left the window says so once, and some browsers also when it only moved on: believed after this time. */
const GONE_MS = 150
/** What a drag says it carries, before it is let go of. */
const FILES = 'Files'

export interface Dropped {
  files: File[]
  /** Names of what is no file. */
  folders: string[]
}

/** What was let go of. Read at once: the browser empties the event after it. */
export function dropped(data: DataTransfer): Dropped {
  const files: File[] = []
  const folders: string[] = []
  for (const item of data.items) {
    if (item.kind !== 'file') continue
    const entry = item.webkitGetAsEntry?.()
    const file = item.getAsFile()
    if (entry?.isDirectory) folders.push(entry.name)
    else if (file) files.push(file)
  }
  return { files, folders }
}

/** `at`: where a drop counts, while `ready`. The answer: files are held over it. */
export function useFileDrop(at: () => Element | null | undefined, ready: () => boolean, take: (what: Dropped) => void): Ref<boolean> {
  const over = ref(false)
  let timer: ReturnType<typeof setTimeout> | undefined
  const counts = (event: DragEvent) => ready() && event.target instanceof Node && !!at()?.contains(event.target)
  const hasFiles = (event: DragEvent) => !!event.dataTransfer?.types.includes(FILES)

  function onOver(event: DragEvent): void {
    if (!hasFiles(event)) return
    event.preventDefault()
    clearTimeout(timer)
    over.value = counts(event)
    event.dataTransfer!.dropEffect = over.value ? 'copy' : 'none'
  }
  function onLeave(event: DragEvent): void {
    if (event.relatedTarget) return
    clearTimeout(timer)
    timer = setTimeout(() => (over.value = false), GONE_MS)
  }
  function onDrop(event: DragEvent): void {
    if (!hasFiles(event)) return
    event.preventDefault()
    over.value = false
    if (counts(event)) take(dropped(event.dataTransfer!))
  }

  onMounted(() => {
    window.addEventListener('dragover', onOver)
    window.addEventListener('dragleave', onLeave)
    window.addEventListener('drop', onDrop)
  })
  onBeforeUnmount(() => {
    clearTimeout(timer)
    window.removeEventListener('dragover', onOver)
    window.removeEventListener('dragleave', onLeave)
    window.removeEventListener('drop', onDrop)
  })
  return over
}
