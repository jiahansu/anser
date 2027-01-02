<script setup lang="ts">
/** Installs a launcher on a computer: one line that its user runs there, or words for an agent that is on it. */
import { computed, onMounted, ref, useTemplateRef } from 'vue'
import { errorText } from '../api/client.ts'
import CopyButton from '../components/CopyButton.vue'
import IconButton from '../components/IconButton.vue'
import PaneHeader from '../components/PaneHeader.vue'
import { t } from '../i18n/index.ts'
import { useConnectCode } from '../lib/connectCode.ts'
import { clock } from '../lib/format.ts'
import { SOURCE } from '../lib/versions.ts'

/** From the releases and not from here: who breaks into the hub puts no program on anybody's computer. */
const FILES = `${SOURCE}/releases/latest/download/anser-launcher-install`
const LINES = {
  unix: { label: 'macOS / Linux', line: `curl -fsSL ${FILES}.sh | sh -s -- ${location.origin}` },
  windows: { label: 'Windows', line: `& ([scriptblock]::Create((irm ${FILES}.ps1))) ${location.origin}` },
} as const
const system = ref<keyof typeof LINES>(/^win/i.test(navigator.platform) ? 'windows' : 'unix')
const line = computed(() => LINES[system.value].line)
const words = computed(() => t('computer.setup.words', { line: line.value }))

const WAYS = ['self', 'agent'] as const
const way = ref<(typeof WAYS)[number]>('self')
const tabs = useTemplateRef<HTMLElement[]>('tabs')
function turn(): void {
  way.value = way.value === 'self' ? 'agent' : 'self'
  tabs.value?.[WAYS.indexOf(way.value)]?.focus()
}

const { code, until, failure, read } = useConnectCode()
onMounted(read)
</script>

<template>
  <PaneHeader :title="t('computer.add')" :back="{ to: '/computers', label: t('computer.page.back') }" />
  <div class="pane-body paper pad" tabindex="0" role="region" :aria-label="t('computer.add')">
    <div class="column">
      <div class="card">
        <div class="tabs" role="tablist" :aria-label="t('computer.setup.ways')">
          <button
            v-for="one in WAYS"
            :id="`way-${one}`"
            :key="one"
            ref="tabs"
            type="button"
            role="tab"
            :aria-selected="way === one"
            aria-controls="way"
            :tabindex="way === one ? 0 : -1"
            @click="way = one"
            @keydown.left.prevent="turn"
            @keydown.right.prevent="turn"
          >
            {{ one === 'self' ? t('computer.setup.self') : t('computer.setup.agent') }}
          </button>
        </div>
        <ol>
          <li>
            <div id="way" role="tabpanel" :aria-labelledby="`way-${way}`" class="stack">
              <p v-if="way === 'agent'">{{ t('computer.setup.give') }}</p>
              <p v-else>{{ system === 'windows' ? t('computer.setup.runWindows') : t('computer.setup.run') }}</p>
              <fieldset>
                <legend class="sr-only">{{ t('common.label.system') }}</legend>
                <label v-for="(one, key) in LINES" :key="key" class="check"><input v-model="system" type="radio" name="system" :value="key" />{{ one.label }}</label>
              </fieldset>
              <div class="beside">
                <pre class="code grow">{{ way === 'agent' ? words : line }}</pre>
                <CopyButton small :text="way === 'agent' ? words : line" :what="way === 'agent' ? t('computer.setup.copyWords') : t('computer.setup.copyLine')" />
              </div>
              <p v-if="way === 'agent'">{{ t('computer.setup.giveNext') }}</p>
              <p v-if="system === 'windows'" class="small muted">{{ t('computer.setup.untried') }}</p>
            </div>
          </li>
          <li>
            <div class="stack">
              <p>{{ t('computer.setup.code') }}</p>
              <div class="beside told">
                <div class="grow wrap">
                  <strong>{{ code || t('connect.code.placeholder') }}</strong>
                  <p class="small muted">{{ code ? t('connect.code.until', { time: clock(until) }) : failure ? errorText(failure) : t('connect.setup.needCode') }}</p>
                </div>
                <CopyButton v-if="code" small :text="code" :what="t('connect.code.copy')" />
                <IconButton v-else-if="failure" icon="refresh" :label="t('common.action.retry')" @click="read" />
              </div>
            </div>
          </li>
          <li>
            <div class="stack">
              <p>{{ t('computer.setup.approve') }}</p>
              <RouterLink to="/todo" class="btn">{{ t('connect.approve.todo') }}</RouterLink>
            </div>
          </li>
        </ol>
      </div>
    </div>
  </div>
</template>

<style scoped>
ol {
  display: flex;
  flex-direction: column;
  gap: 1.5rem;
  margin: 0;
  padding-left: 1.5rem;
  list-style: decimal;
}
li::marker {
  font-weight: 700;
}
/* Large text on a small screen: what copies the line stands under it. */
.beside > pre {
  flex: 999 1 10rem;
}
fieldset {
  display: flex;
  flex-wrap: wrap;
  gap: 0.25rem 1.25rem;
  min-width: 0;
  margin: 0;
  padding: 0;
  border: 0;
}
</style>
