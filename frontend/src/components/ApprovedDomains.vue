<script setup lang="ts">
/** Section 9, approved e-mail domains: the admins' list, a card of the user administration page. */
import { computed, nextTick, onMounted, reactive, ref } from 'vue'
import { I18nT } from 'vue-i18n'
import { ApiError, errorText } from '../api/client.ts'
import { api } from '../api/index.ts'
import type { ApprovedDomainOut } from '../api/types.ts'
import { t } from '../i18n/index.ts'
import { announce } from '../lib/a11y.ts'
import { dateTime, domainInput, waitingAt } from '../lib/format.ts'
import { useOffered } from '../lib/ways.ts'
import { useChats } from '../stores/chats.ts'
import ConfirmDialog from './ConfirmDialog.vue'

/** A domain went in, and with it the accounts of that domain that waited: the account list is out of date. */
const emit = defineEmits<{ added: [] }>()

const domains = ref<ApprovedDomainOut[] | null>(null)
/** What the withdrawal of a pre-approval says depends on them. */
defineExpose({ domains })
const loadError = ref('')
async function load(): Promise<void> {
  loadError.value = ''
  try {
    domains.value = (await api.domains()).items
  } catch (reason) {
    loadError.value = errorText(reason)
  }
}
onMounted(load)

const typed = ref('')
const adding = ref(false)
const addError = ref('')
const added = ref('')
/** A refusal goes next to the field, also when the dialog asked first: this never throws. */
async function add(): Promise<void> {
  if (adding.value) return
  adding.value = true
  addError.value = added.value = ''
  try {
    const { domain, approved } = await api.addDomain(domainInput(typed.value))
    added.value = approved ? t('domains.add.doneWithAccounts', { domain: domain.domain, n: approved }) : t('domains.add.done', { domain: domain.domain })
    typed.value = ''
    emit('added')
    await load()
  } catch (reason) {
    addError.value = errorText(reason)
    // Another admin put it there: show it.
    if (reason instanceof ApiError && reason.code === 'DOMAIN_EXISTS') await load()
  } finally {
    adding.value = false
  }
}

/** Adding lets in at once the accounts of that domain that wait, and no removal takes them out again: ask first.
    `domain` and `waiting` keep the words while the dialog closes. */
const offer = reactive({ open: false, domain: '', waiting: 0 })
const chats = useChats()
const { google, both } = useOffered()
function submit(): void {
  if (adding.value) return
  const domain = domainInput(typed.value).trim().toLowerCase()
  const waiting = waitingAt(domain, (chats.todo?.users ?? []).filter((user) => !user.unconfirmed))
  if (waiting) Object.assign(offer, { open: true, domain, waiting })
  else void add()
}

const removing = ref<ApprovedDomainOut | null>(null)
/** Keeps the words while the dialog closes. */
const subject = ref<ApprovedDomainOut | null>(null)
const asking = computed({ get: () => !!removing.value, set: (open: boolean) => void (open || (removing.value = null)) })
const heading = ref<HTMLElement>()
async function remove(): Promise<void> {
  const { id, domain } = subject.value!
  try {
    await api.removeDomain(id)
    // What the card still says about an add is over, most of all when it was this domain.
    added.value = ''
    announce(t('domains.remove.done', { domain }))
  } finally {
    // Also after a refusal: another admin removed it first.
    await load()
  }
}
/** Ionic hands the focus back to the pressed button. When that went with its row, removed here or by another admin
    first, the heading takes it. */
const settle = () => nextTick(() => void (domains.value?.some((item) => item.id === subject.value?.id) || heading.value?.focus()))
</script>

<template>
  <section class="card rows" aria-labelledby="u-domains">
    <h3 id="u-domains" ref="heading" tabindex="-1">{{ t('domains.heading') }}</h3>
    <div class="small muted wrap about">
      <p>{{ both ? t('domains.about.whoEither') : google ? t('domains.about.whoGoogle') : t('domains.about.who') }}</p>
      <p v-if="both || !google">{{ t('domains.about.guests') }}</p>
      <p v-if="google">{{ t('domains.about.elsewhere') }}</p>
      <p>{{ t('domains.about.exact') }}</p>
      <p>{{ t('domains.about.adding') }}</p>
      <p>{{ t('domains.about.removing') }}</p>
    </div>

    <form class="rows" :aria-label="t('domains.add.form')" novalidate @submit.prevent="submit">
      <div class="has-acts add">
        <label class="field"
          >{{ t('domains.add.label')
          }}<input
            v-model="typed"
            class="input"
            type="text"
            inputmode="url"
            autocomplete="off"
            autocapitalize="none"
            spellcheck="false"
            :aria-invalid="addError ? 'true' : undefined"
            aria-describedby="domain-error"
        /></label>
        <button type="submit" class="btn primary" :disabled="adding">{{ t('domains.add.action') }}</button>
      </div>
      <p id="domain-error" class="error small" role="alert">{{ addError }}</p>
      <p role="status" class="muted wrap">{{ added }}</p>
    </form>

    <template v-if="loadError">
      <p class="error" role="alert">{{ loadError }}</p>
      <button type="button" class="btn" @click="load">{{ t('common.action.retry') }}</button>
    </template>
    <p v-else-if="!domains" class="muted" role="status">{{ t('common.loading') }}</p>
    <p v-else-if="!domains.length" class="muted">{{ t('domains.empty') }}</p>
    <ul v-if="domains?.length" class="rows">
      <li v-for="item in domains" :key="item.id" class="has-acts">
        <div class="wrap">
          <strong>{{ item.domain }}</strong>
          <I18nT keypath="domains.addedBy" tag="div" class="small muted" scope="global">
            <template #who>{{ item.added_by.name || item.added_by.email }}</template>
            <template #time
              ><time :datetime="item.created_at">{{ dateTime(item.created_at) }}</time></template
            >
          </I18nT>
        </div>
        <button type="button" class="btn danger" :aria-label="t('domains.remove.aria', { domain: item.domain })" @click="subject = removing = item">{{ t('common.action.remove') }}</button>
      </li>
    </ul>

    <ConfirmDialog v-model:open="offer.open" :title="t('domains.offer.title', { domain: offer.domain })" :action="t('domains.add.action')" :run="add">
      <p class="wrap">{{ t('domains.offer.waiting', { n: offer.waiting, domain: offer.domain }) }}</p>
      <p>{{ t('domains.offer.kept') }}</p>
    </ConfirmDialog>

    <ConfirmDialog v-model:open="asking" :title="t('domains.remove.title', { domain: subject?.domain ?? '' })" :action="t('common.action.remove')" danger :run="remove" @closed="settle">
      <p class="wrap">{{ t('domains.remove.later', { domain: subject?.domain ?? '' }) }}</p>
      <p>{{ t('domains.remove.kept') }}</p>
    </ConfirmDialog>
  </section>
</template>

<style scoped>
.about {
  display: flex;
  flex-direction: column;
  gap: 0.375rem;
}
/* Both stay in the page while empty, to be read out when their text comes. */
form > p:not(:empty) {
  margin-top: 0.5rem;
}
/* A whole domain stays readable while it is typed: below this the button goes to its own line. */
@container pane (width < 28rem) {
  .rows > .add {
    grid-template-columns: minmax(0, 1fr);
  }
}
li {
  padding: 0.75rem 0;
}
li + li {
  border-top: 1px solid var(--line);
}
</style>
