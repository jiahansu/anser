<script setup lang="ts">
import { iconPath } from '../lib/groupLook.ts'

const PATHS = {
  chats: 'M4 5h16v11H11l-4 4v-4H4z',
  todo: 'M5 4h14v16H5zM8.5 12l2.5 2.5 4.5-5',
  agents: 'M7 8h10v9H7zM12 8V4M4 12v3M20 12v3M10 12v1M14 12v1',
  log: 'M12 4a8 8 0 1 0 0 16 8 8 0 0 0 0-16M12 8v4l3 2',
  me: 'M12 4a4 4 0 1 0 0 8 4 4 0 0 0 0-8M4.5 20c1-4 4-5 7.5-5s6.5 1 7.5 5',
  plus: 'M12 5v14M5 12h14',
  minus: 'M5 12h14',
  newGroup:
    'M8.5 5.2a3.3 3.3 0 1 0 0 6.6 3.3 3.3 0 0 0 0-6.6M2.5 19.2c.6-3.5 2.9-5 6-5s5.4 1.5 6 5M14.2 5.4a3.3 3.3 0 0 1 0 6.2M19 12.5v6M16 15.5h6',
  newAgent: 'M4.5 8.5h9V17h-9zM9 8.5v-4M2 11.5v2.5M7.3 12v1M10.7 12v1M19 9.5v6M16 12.5h6',
  picture: 'M4 5h16v14H4zM4 16.5l4.5-4.5 3.5 3.5 3-3 5 5M15.5 9v.01',
  back: 'M15 5l-7 7 7 7',
  forward: 'M9 5l7 7-7 7',
  people:
    'M9 5a3.5 3.5 0 1 0 0 7 3.5 3.5 0 0 0 0-7M3 19c.6-3.5 3-5 6-5s5.4 1.5 6 5M16 5.5a3.5 3.5 0 0 1 0 6.5M18 14.5c1.7.7 2.7 2.2 3 4.5',
  /** The people as an administrator has them: their accounts. */
  badge: 'M3.5 5.5h17v13h-17zM8.7 8.8a1.9 1.9 0 1 0 0 3.8 1.9 1.9 0 0 0 0-3.8M5.9 16c.4-1.5 1.4-2.1 2.8-2.1s2.4.6 2.8 2.1M14.5 10h3M14.5 13.5h3',
  info: 'M12 4a8 8 0 1 0 0 16 8 8 0 0 0 0-16M12 11v5M12 8v.01',
  crown: 'M4 8l4 4 4-7 4 7 4-4-2 11H6z',
  lock: 'M6 11h12v9H6zM8.5 11V8a3.5 3.5 0 0 1 7 0v3',
  send: 'M4 12l16-8-5 16-3.5-6.5zM11.5 13.5L20 4',
  down: 'M12 5v14M6 13l6 6 6-6',
  search: 'M11 5a6 6 0 1 0 0 12 6 6 0 0 0 0-12M15.5 15.5L20 20',
  question: 'M12 4a8 8 0 1 0 0 16 8 8 0 0 0 0-16M9.8 10a2.3 2.3 0 1 1 3.2 2.1c-.7.3-1 .8-1 1.5M12 16.5v.01',
  check: 'M5 12.5l4.5 4.5L19 7.5',
  pause: 'M9 6v12M15 6v12',
  play: 'M8 5.5v13l10.5-6.5z',
  plug: 'M9 4v5M15 4v5M7 9h10v3a5 5 0 0 1-10 0zM12 17v4',
  file: 'M7 3.5h7l4 4v13H7zM14 3.5v4h4',
  megaphone: iconPath('megaphone')!,
  backup: 'M4.5 6.5c0-1.7 3.4-3 7.5-3s7.5 1.3 7.5 3-3.4 3-7.5 3-7.5-1.3-7.5-3v11c0 1.7 3.4 3 7.5 3s7.5-1.3 7.5-3v-11M12 12.5v5M9.8 15.3l2.2 2.2 2.2-2.2',
  download: 'M12 4v11M7 10.5l5 5 5-5M5 20h14',
  clip: 'M18.8 11.2l-7.7 7.7a4.6 4.6 0 0 1-6.5-6.5l8-8a3.1 3.1 0 0 1 4.4 4.4l-7.8 7.8a1.55 1.55 0 0 1-2.2-2.2l7-7',
  globe: iconPath('globe')!,
  unfold: 'M6 9l6 6 6-6',
  joinAgent: 'M4.5 8.5h8V17h-8zM8.5 8.5v-4M2 11.5v2.5M7 12v1M10 12v1M22 12.75h-6.5M18.2 10l-2.75 2.75 2.75 2.75',
  outAgent: 'M9.5 4H3v16h6.5M6 12h4M8.5 9.8l2.2 2.2-2.2 2.2M13.9 9.5h7.5V17h-7.5zM17.65 9.5V6.7M16.2 12.7v.8M19.1 12.7v.8',
  joinGroup:
    'M8.5 5.2a3.3 3.3 0 1 0 0 6.6 3.3 3.3 0 0 0 0-6.6M2.5 19.2c.6-3.5 2.9-5 6-5s5.4 1.5 6 5M14.2 5.4a3.3 3.3 0 0 1 0 6.2M22.5 15.5H17M19.5 12.9l-2.6 2.6 2.6 2.6',
  newPerson: 'M9.5 4.8a3.5 3.5 0 1 0 0 7 3.5 3.5 0 0 0 0-7M3 19.5c.6-3.7 3-5.3 6.5-5.3s5.9 1.6 6.5 5.3M19 7.5v6M16 10.5h6',
  trash: 'M4.5 7h15M9.5 7V4.5h5V7M6.5 7l.9 12.5h9.2L17.5 7M10.3 10.5V16M13.7 10.5V16',
  refresh: 'M19.5 12a7.5 7.5 0 1 1-2.3-5.4M19.5 3.8v4.4h-4.4',
  fold: 'M6 15l6-6 6 6',
  larger: 'M9 4.5H4.5V9M15 4.5h4.5V9M9 19.5H4.5V15M15 19.5h4.5V15',
  smaller: 'M4.5 9H9V4.5M19.5 9H15V4.5M4.5 15H9v4.5M19.5 15H15v4.5',
  close: 'M6.5 6.5l11 11M17.5 6.5l-11 11',
  pencil: 'M4.5 19.5l1-4.5L16 4.5l3.5 3.5L9 18.5zM13.5 7l3.5 3.5',
  more: 'M6 12v.01M12 12v.01M18 12v.01',
  copy: 'M9 9h10.5v10.5H9zM15 9V4.5H4.5V15H9',
  reply: 'M9.5 5.5l-5 5 5 5M4.5 10.5H14a5.5 5.5 0 0 1 5.5 5.5v2.5',
  select: 'M12 6.5v11M8.5 4.5c2 0 3.5.6 3.5 2 0-1.4 1.5-2 3.5-2M8.5 19.5c2 0 3.5-.6 3.5-2 0 1.4 1.5 2 3.5 2',
  computer: 'M3 4.5h18v11.5H3zM12 16v3.5M8 19.5h8',
} as const

export type IconName = keyof typeof PATHS
withDefaults(defineProps<{ name: IconName; size?: number; weight?: number }>(), { size: 22, weight: 1.9 })
</script>

<template>
  <svg class="icon" :style="{ width: `${size / 16}rem`, height: `${size / 16}rem` }" viewBox="0 0 24 24" aria-hidden="true">
    <path
      :d="PATHS[name]"
      fill="none"
      stroke="currentColor"
      :stroke-width="weight"
      stroke-linecap="round"
      stroke-linejoin="round"
    />
  </svg>
</template>
