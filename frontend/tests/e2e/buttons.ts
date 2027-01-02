/** The rules for buttons (`../../AGENTS.md`, "Buttons") by geometry, as one function that runs in the page: what is uneven
    on the screen, in words. Part of `checkScreen`, so every screen of `screens/` is held to them at every width, in both
    languages, at 100% and at 200% text. `buttons.spec.ts` shows once for each rule that a fault is seen. */
export function uneven(): string[] {
  const found = new Set<string>()
  /** What a button is measured against: a card, a dialog, a part of a pane. */
  const SCOPE = '.card, .program, .announcement, .dialog-foot, .dialog-body, .facts, .foot, .foot > .column, .members, .people, .entries, .bubble, .box, .code-box, .note, .thread, .pane-body, .pane, .reply, .files > li'
  /** Looks of their own, listed in frontend/AGENTS.md, "Buttons". */
  const OWN_LOOK = '.btn, .link-btn, .entry, .option, .original, .send, .still, .picture, .screen, .in-place, .dress, .line-btn, .state, [role=tab]'
  const near = (a: number, b: number) => Math.abs(a - b) <= 1
  // `checkVisibility`: what a closed fold holds still has a place.
  const shown = (el: Element) => el.checkVisibility() && el.getClientRects().length > 0 && getComputedStyle(el).visibility !== 'hidden' && !el.closest('.sr-only')
  const name = (el: Element) => `"${(el.textContent || el.getAttribute('aria-label') || '').replace(/\s+/g, ' ').trim().slice(0, 40)}"`
  const icon = (el: Element) => el.matches('.icon-only')
  const rem = parseFloat(getComputedStyle(document.documentElement).fontSize)

  for (const el of document.querySelectorAll('button')) if (shown(el) && !el.matches(OWN_LOOK)) found.add(`a button without the shared look: ${name(el)}`)

  // Without a word: a picture, its name in full for the ear and for the eye, a place that a finger hits.
  for (const el of document.querySelectorAll<HTMLElement>('.btn, .send')) {
    if (!shown(el) || el.textContent!.trim()) continue
    const { width, height } = el.getBoundingClientRect()
    if (![...el.querySelectorAll('svg')].some(shown)) found.add(`an empty button: ${name(el)}`)
    if (!el.ariaLabel || el.title !== el.ariaLabel) found.add(`an icon named ${name(el)} with the tooltip "${el.title}"`)
    if (Math.min(width, height) < 43.5) found.add(`an icon of ${Math.round(width)} × ${Math.round(height)} px: ${name(el)}`)
  }

  const buttons = [...document.querySelectorAll<HTMLElement>('.btn')].filter((el) => shown(el) && !el.closest('.pane-head, .title, .dialog-head') && !el.matches('.jump, .attach'))
  /** Everything else that can be seen: words and controls. */
  const others: { node: Node; boxes: DOMRect[] }[] = []
  const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT)
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    const parent = node.parentElement!
    if (!node.textContent!.trim() || parent.closest('.btn, script, style, [popover]') || !shown(parent)) continue
    const range = document.createRange()
    range.selectNodeContents(node)
    others.push({ node, boxes: [...range.getClientRects()] })
  }
  for (const el of document.querySelectorAll('input, select, textarea, img, svg, iframe')) if (shown(el) && !el.closest('.btn')) others.push({ node: el, boxes: [el.getBoundingClientRect()] })

  const box = new Map(buttons.map((el) => [el, el.getBoundingClientRect()]))
  const at = (el: HTMLElement) => box.get(el)!
  /** Beside each other: more than a hair of common height. */
  const level = (a: DOMRect, b: DOMRect) => Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top) > 3
  const lines = (all: HTMLElement[]) => {
    const rows: HTMLElement[][] = []
    for (const el of all) {
      const row = rows.find((row) => level(at(row[0]!), at(el)))
      if (row) row.push(el)
      else rows.push([el])
    }
    return rows
  }
  const text = (node: Node) => (node instanceof Element ? node : node.parentElement!)
  const inner = (el: Element) => {
    const [{ left, right }, style] = [el.getBoundingClientRect(), getComputedStyle(el)]
    return { left: left + parseFloat(style.paddingLeft) + parseFloat(style.borderLeftWidth), right: right - parseFloat(style.paddingRight) - parseFloat(style.borderRightWidth) }
  }

  // One look, and one height unless a label takes two lines or a code needs more.
  for (const el of buttons) {
    const range = document.createRange()
    range.selectNodeContents(el)
    const tops = [...range.getClientRects()].map((rect) => rect.top)
    const single = !tops.length || Math.max(...tops) - Math.min(...tops) < 0.9 * rem
    const style = getComputedStyle(el)
    if (style.borderTopLeftRadius !== '8px' || style.fontWeight !== '700') found.add(`another look, radius ${style.borderTopLeftRadius} and weight ${style.fontWeight}: ${name(el)}`)
    if (parseFloat(style.paddingLeft) > 0.5 * rem + 0.1 && !el.closest('.older')) found.add(`more than 0.5rem beside the label: ${name(el)}`)
    if (at(el).width > 54 * rem) found.add(`wider than any card, ${Math.round(at(el).width)} px: ${name(el)}`)
    if (el.matches('.danger.solid') && !el.closest('.dialog-body')) found.add(`filled red outside a dialog: ${name(el)}`)
    if (single && !el.matches('.code') && !near(at(el).height, 2.75 * rem)) found.add(`height ${at(el).height / rem}rem, not 2.75: ${name(el)}`)
    if (el.scrollWidth > el.clientWidth + 1) found.add(`a label leaves its button: ${name(el)}`)
  }

  // The words and controls a button stands among: the nearest thing around it that holds more than buttons.
  const places = new Map<Element, HTMLElement[]>()
  for (const el of buttons) {
    let place = el.parentElement!
    while (!place.matches(SCOPE) && !others.some(({ node }) => place.contains(node))) place = place.parentElement!
    places.set(place, [...(places.get(place) ?? []), el])
  }
  const columns = new Map<Element, HTMLElement[]>()
  for (const [place, all] of places) {
    const words = others.filter(({ node }) => place.contains(node))
    for (const line of lines(all)) {
      const rects = line.map(at)
      const beside = words.map(({ node, boxes }) => ({ node, boxes: boxes.filter((rect) => rects.some((own) => level(own, rect))) })).filter(({ boxes }) => boxes.length)
      if (beside.length) {
        // At the right of what it belongs to, and that is no link. In a pane of details all of them are one column.
        const [card, scope] = [place.closest(SCOPE)!, place.closest('.info') ?? place.closest(SCOPE)!]
        const end = Math.max(...rects.map((rect) => rect.right))
        const gap = inner(place.closest('.has-acts, .beside') ?? card).right - end
        if (beside.some(({ boxes }) => boxes.some((rect) => rect.left > end - 1))) found.add(`words at the right of ${line.map(name).join(', ')}`)
        else if (!line.every((el) => el.matches('.more > .btn, .value > .icon-only')) && Math.abs(gap) > (place.closest('.entries') ? 0.5 * rem + 1 : 1)) found.add(`${line.map(name).join(', ')} beside a value, ${Math.round(gap)} px from the right edge`)
        // What opens the rest of a row's actions stands at the end of that row, and is not of the column either.
        if (line.every((el) => el.matches('.more > .btn'))) {
          const left = inner(line[0]!.closest('li, .item, .has-acts')!).right - end
          if (!near(left, 0)) found.add(`${line.map(name).join(', ')} opens the rest of its row, ${Math.round(left)} px from the edge`)
          continue
        }
        // What copies a value belongs to that value, not to the column: right behind it.
        if (line.every((el) => el.matches('.value > .icon-only'))) {
          const own = beside.filter(({ node }) => line[0]!.parentElement!.contains(node))
          // Over two lines it stands behind the block of them.
          const words = Math.max(...own.flatMap(({ node, boxes }) => (boxes.length > 1 ? [text(node).getBoundingClientRect().right] : boxes.map((rect) => rect.right))))
          // In a bubble its empty edge may lie over the time: the picture stands nearer.
          if (!near(words, rects[0]!.left) && !(line[0]!.closest('.bubble') && Math.abs(words - 0.375 * rem - rects[0]!.left) <= 1)) found.add(`${line.map(name).join(', ')} ${Math.round(rects[0]!.left - words)} px behind its value`)
          continue
        }
        if (beside.every(({ node }) => text(node).closest('a:not(.entry, .who)'))) found.add(`only a link beside ${line.map(name).join(', ')}`)
        // Before a "⋯" they are a column of that list; it is no part of it. Of icons side by side the last one is in the column.
        const column = place.closest('ul:has(> li > .more, > li > .acts-more > .more)') ?? scope
        const own = line.every(icon) ? [line.reduce((a, b) => (at(a).right > at(b).right ? a : b))] : line.filter((el) => !el.matches('.more > .btn'))
        columns.set(column, [...(columns.get(column) ?? []), ...own])
        continue
      }
      // Nothing but buttons on this line: equal shares, and the whole width; icons stay squares, at the right, and so does a "⋯".
      const shares = line.filter((el) => line.every(icon) || !el.matches('.more > .btn')).map(at)
      if (shares.some((rect) => !near(rect.width, shares[0]!.width))) found.add(`unequal widths side by side: ${line.map((el) => `${name(el)} ${Math.round(at(el).width)}`).join(', ')}`)
      const [room, left, right] = [inner(place), Math.min(...rects.map((rect) => rect.left)), Math.max(...rects.map((rect) => rect.right))]
      const [before, after] = [left - room.left, room.right - right]
      // The whole width, but for the edge a list gives its entries. What loads more of a conversation is in its middle.
      const edge = place.closest('.entries') ? 0.5 * rem + 1 : 1
      const squares = line.every(icon) && rects.every((rect) => near(rect.width, 2.75 * rem))
      // What belongs to one row of a list is as wide below a long name as beside a short one.
      if (line.every((el) => el.closest('.acts-more')) ? !near(after, 0) || before < -1 : line[0]!.closest('.older') ? !near(before, after) : squares ? after > edge || before < -1 : before > edge || after > edge || !near(before, after))
        found.add(`${line.map(name).join(', ')} alone on the line, ${Math.round(before)} px from the left and ${Math.round(after)} px from the right`)
    }
  }
  // Beside values, people, fields: two of one card that are over each other have the same edges.
  for (const all of columns.values())
    for (const [n, a] of all.entries())
      for (const b of all.slice(n + 1)) {
        const [one, two] = [at(a), at(b)]
        // An icon is no wider than it needs: the same right edge.
        if (!level(one, two) && Math.min(one.right, two.right) - Math.max(one.left, two.left) > 1 && !(near(one.right, two.right) && (icon(a) || icon(b) || near(one.left, two.left))))
          found.add(`not one column: ${name(a)} ${Math.round(one.left)} to ${Math.round(one.right)}, ${name(b)} ${Math.round(two.left)} to ${Math.round(two.right)}`)
      }

  for (const group of document.querySelectorAll('.actions')) {
    const all = buttons.filter((el) => group.contains(el))
    const rows = lines(all)
    if (rows.length > 1 && rows.length < all.length) found.add(`some side by side, some under each other: ${all.map(name).join(', ')}`)
    const { columnGap, rowGap } = getComputedStyle(group)
    if (all.length > 1 && !(near(parseFloat(columnGap), 0.5 * rem) && near(parseFloat(rowGap), 0.5 * rem))) found.add(`${columnGap} and ${rowGap} between, not 0.5rem: ${all.map(name).join(', ')}`)
    for (const [n, el] of all.slice(1).entries()) if (level(at(el), at(all[n]!)) ? at(el).left < at(all[n]!).left : at(el).top < at(all[n]!).top) found.add(`read in another order than seen: ${name(all[n]!)}, ${name(el)}`)
    const labelled = all.filter((el) => !el.matches('.icon-only'))
    if (labelled.some((el) => !near(at(el).width, at(labelled[0]!).width))) found.add(`unequal widths in a row: ${labelled.map((el) => `${name(el)} ${Math.round(at(el).width)}`).join(', ')}`)
    const main = all.findIndex((el) => el.matches('.primary, .solid'))
    const red = all.findIndex((el) => el.matches('.danger'))
    if (main < 0 && red >= 0 && all.slice(red).some((el) => !el.matches('.danger'))) found.add(`the dangerous one is not the last: ${name(all[red]!)}`)
    if (all.length > 1 && main >= 0 && main !== (rows.length > 1 ? 0 : all.length - 1)) found.add(`the main action is neither at the right nor on top: ${name(all[main]!)}`)
  }
  for (const link of document.querySelectorAll('.link-btn:not(.inline)'))
    if (shown(link)) for (const el of buttons) if (el.parentElement === link.parentElement && level(at(el), link.getBoundingClientRect())) found.add(`a text link beside a button: ${name(link)}, ${name(el)}`)
  for (const link of document.querySelectorAll('a')) if (shown(link) && !link.matches(`${OWN_LOOK}, .provider`) && getComputedStyle(link).borderTopStyle !== 'none') found.add(`a link drawn as a button of its own: ${name(link)}`)
  const PART = 'li, form, .item, .card, .dialog-body, .foot'
  for (const part of document.querySelectorAll(PART)) {
    const own = buttons.filter((el) => el.matches('.primary, .solid') && el.closest(PART) === part)
    if (own.length > 1) found.add(`more than one main action: ${own.map(name).join(', ')}`)
  }
  return [...found]
}
