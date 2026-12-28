export async function copyText(text: string): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(text)
    return true
  } catch {
    // Clipboard API is missing on plain http or was refused.
    const area = document.createElement('textarea')
    area.value = text
    area.style.cssText = 'position:fixed;opacity:0'
    document.body.append(area)
    const back = document.activeElement
    area.select()
    const done = document.execCommand('copy')
    area.remove()
    if (back instanceof HTMLElement) back.focus()
    return done
  }
}
