/** Actions of equal standing (AGENTS.md, "Buttons"): equal shares of the width side by side; one label without room on one
    line puts all under each other, never some of them. `decision`: the way back first, the action last; under each other the
    action comes first, in the page as on the screen. `pairs`: four of one entry of a list, two by two before that. */
import { Comment, Fragment, cloneVNode, defineComponent, h, nextTick, onBeforeUnmount, onMounted, onUpdated, ref, type VNode } from 'vue'

/** What a slot renders, out of the fragments of `v-for`. A `v-if` that shows nothing still counts here: the key of what
    stands after it must not change with it. */
const flat = (nodes: VNode[]): VNode[] => nodes.flatMap((node) => (node.type === Fragment ? flat(node.children as VNode[]) : [node]))

export default defineComponent({
  props: { as: { type: String, default: 'div' }, decision: Boolean, pairs: Boolean },
  setup(props, { slots }) {
    const root = ref<HTMLElement>()
    const way = ref<'' | 'pairs' | 'under'>('')

    /** Which way depends on the labels alone, in whatever language, text size and width. */
    async function measure(): Promise<void> {
      const box = root.value
      if (!box?.offsetWidth) return
      const widths = () => [...box.children].map((child) => (child as HTMLElement).getBoundingClientRect().width)
      // As high as before all the while: a conversation that stands at its end would lose it.
      box.style.height = `${box.offsetHeight}px`
      box.classList.remove('pairs', 'under')
      const given = widths()
      box.classList.add('measured')
      const needed = widths()
      box.classList.remove('measured')
      if (way.value) box.classList.add(way.value)
      box.style.height = ''
      const half = (box.offsetWidth - (parseFloat(getComputedStyle(box).columnGap) || 0)) / 2
      const now = needed.every((width, k) => width <= given[k]! + 0.5) ? '' : props.pairs && needed.length === 4 && Math.max(...needed) <= half + 0.5 ? 'pairs' : 'under'
      if (now === way.value) return
      // The nodes change places, and a node that moves loses the focus. Taken by somebody else meanwhile, it stays there.
      const held = document.activeElement
      way.value = now
      await nextTick()
      if (held instanceof HTMLElement && box.contains(held) && document.activeElement === document.body) held.focus({ preventScroll: true })
    }

    let sizes: ResizeObserver | undefined
    let [width, height] = [0, 0]
    onMounted(() => {
      void measure()
      // Less than a pixel is rounding: Safari has some after each measuring, and the rows would call each other.
      sizes = new ResizeObserver(() => {
        const now = root.value!.getBoundingClientRect()
        if (Math.abs(now.width - width) < 1 && Math.abs(now.height - height) < 1) return
        ;[width, height] = [now.width, now.height]
        void measure()
      })
      sizes.observe(root.value!)
      document.fonts?.addEventListener('loadingdone', measure)
    })
    onUpdated(() => void measure())
    onBeforeUnmount(() => {
      sizes?.disconnect()
      document.fonts?.removeEventListener('loadingdone', measure)
    })

    return () => {
      const actions = flat(slots.default?.() ?? [])
        .map((node, k) => cloneVNode(node, { key: node.key === null ? k : `own-${String(node.key)}` }))
        .filter((node) => node.type !== Comment)
      return h(props.as, { ref: root, class: ['actions', way.value] }, way.value === 'under' && props.decision ? actions.reverse() : actions)
    }
  },
})
