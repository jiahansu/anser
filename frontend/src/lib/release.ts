/** Is there a newer page on the server than the one in this tab? The name of its script is made from its content. */
export const entryOf = (page: Document) => page.querySelector('script[type="module"][src]')?.getAttribute('src') ?? ''

export async function outdated(): Promise<boolean> {
  try {
    const answer = await fetch('/', { cache: 'no-cache' })
    if (!answer.ok) return false
    const [mine, theirs] = [entryOf(document), entryOf(new DOMParser().parseFromString(await answer.text(), 'text/html'))]
    return !!mine && !!theirs && mine !== theirs
  } catch {
    // Away again: the next connection asks once more.
    return false
  }
}
