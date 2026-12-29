/// <reference types="vite/client" />
import 'vue'

declare module 'vue' {
  /** What HTML allows on every element and Vue's types do not have. `true`: written without a value. */
  interface HTMLAttributes {
    autofocus?: boolean | 'true' | 'false'
    popover?: true | 'auto' | 'hint' | 'manual'
  }
  interface ButtonHTMLAttributes {
    popovertarget?: string
  }
}
