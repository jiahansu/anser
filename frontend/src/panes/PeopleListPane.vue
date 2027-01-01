<script setup lang="ts">
/** Everybody one can write to in private. Nobody shows as online. */
import { computed, onMounted, ref } from 'vue'
import { errorText } from '../api/client.ts'
import AppAvatar from '../components/AppAvatar.vue'
import ChatButton from '../components/ChatButton.vue'
import FailedNote from '../components/FailedNote.vue'
import { t } from '../i18n/index.ts'
import { useKeptFocus } from '../lib/held.ts'
import { usePeople } from '../lib/people.ts'
import { sought } from '../lib/sought.ts'
import { useDirectory } from '../stores/directory.ts'

const directory = useDirectory()
const query = ref('')
const needle = computed(() => sought(query.value))
const { people, cut, waits, failure: unasked, retry } = usePeople(() => needle.value)
const rows = ref<HTMLElement>()
useKeptFocus(rows)
const failure = ref<unknown>(null)
async function load(): Promise<void> {
  failure.value = null
  await directory.loadPeople().catch((reason) => (failure.value = reason))
}
onMounted(load)
const count = computed(() => {
  if (!directory.people) return failure.value ? '' : t('common.loading')
  if (unasked.value) return ''
  if (waits.value) return t('common.loading')
  return t(cut.value ? 'person.list.first' : 'person.list.count', { n: people.value.length })
})
</script>

<template>
  <section class="pane list" :aria-label="t('person.list.aria')">
    <header class="head">
      <h1 tabindex="-1">{{ t('common.page.people') }}</h1>
      <label>
        <span class="sr-only">{{ t('person.list.search') }}</span>
        <input v-model="query" class="input search" type="search" autocomplete="off" :placeholder="t('person.list.search')" />
      </label>
      <p class="tiny muted" role="status">{{ count }}</p>
    </header>
    <div class="pane-body entries">
      <div v-if="failure && !directory.people" class="pad">
        <FailedNote :text="errorText(failure)" @retry="load" />
      </div>
      <ul v-else ref="rows">
        <li v-for="person in people" :key="person.id" class="entry" :title="person.email">
          <AppAvatar :user="person" />
          <span class="lines">
            <strong class="clip">{{ person.name }}</strong>
            <span class="small sub clip">{{ person.email }}</span>
          </span>
          <ChatButton :person="person" />
        </li>
      </ul>
      <div v-if="unasked" class="pad"><FailedNote :text="errorText(unasked)" @retry="retry" /></div>
      <p v-else-if="directory.people && !people.length && !waits" class="pad muted">{{ needle ? t('person.list.none') : t('person.list.empty') }}</p>
    </div>
  </section>
</template>

<style scoped>
.head {
  flex: none;
  display: flex;
  flex-direction: column;
  gap: 0.625rem;
  padding: 1rem 1rem 0.625rem;
}
/* As high as beside the buttons of the other lists. */
h1 {
  min-height: 2.75rem;
  display: flex;
  align-items: center;
  font-size: 1.375rem;
  line-height: 1.3;
}
.entries {
  padding: 0 0.5rem 0.75rem;
}
/* The one thing to do with a row: a press anywhere on it does it. */
.entry {
  position: relative;
  padding-right: 0.5rem;
}
.entry > .btn::after {
  content: '';
  position: absolute;
  inset: 0;
  border-radius: 10px;
}
.lines {
  flex: 1;
  min-width: 0;
  display: flex;
  flex-direction: column;
  line-height: 1.45;
}
.pad {
  padding: 0.75rem 0.5rem;
}
</style>
