/** The dialogs that are open (`AppDialog.vue`), the topmost last: what is below one is not being read, and no key is for it. */
import { shallowRef } from 'vue'

export const dialogs = shallowRef<readonly symbol[]>([])
