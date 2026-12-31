<script setup lang="ts">
/** Which version this is, what each one changed, and whose work is in it. Nothing here is asked of the hub. */
import decoder from '#heic-decoder'
import OperatorLogo from '../components/OperatorLogo.vue'
import PaneHeader from '../components/PaneHeader.vue'
import ProductLogo from '../components/ProductLogo.vue'
import { t } from '../i18n/index.ts'
import { date } from '../lib/format.ts'
import { VERSIONS, SOURCE } from '../lib/versions.ts'

const [current] = VERSIONS
</script>

<template>
  <PaneHeader :title="t('common.page.about')" :back="{ to: '/me', label: t('common.back.account') }" top />
  <div class="pane-body paper pad">
    <div class="column">
      <section class="card" aria-labelledby="version-title">
        <OperatorLogo />
        <div class="product-name"><ProductLogo /></div>
        <h2 id="version-title">{{ t('about.version', { version: current.version }) }}</h2>
        <p class="muted">{{ t('about.released', { day: date(current.day) }) }}</p>
        <p>{{ t('about.what') }}</p>
      </section>
      <section class="card" aria-labelledby="notes-title">
        <h2 id="notes-title">{{ t('about.notes.heading') }}</h2>
        <ol class="releases">
          <li v-for="release in VERSIONS" :key="release.version">
            <h3>{{ t('about.version', { version: release.version }) }}</h3>
            <p class="small muted">{{ date(release.day) }}</p>
            <ul class="notes">
              <li v-for="note in release.notes" :key="note">{{ t(note) }}</li>
            </ul>
          </li>
        </ol>
        <p>
          <a :href="`${SOURCE}/releases`" target="_blank" rel="noopener noreferrer" class="link-btn">{{ t('about.notes.more') }}</a>
        </p>
      </section>
      <section class="card" aria-labelledby="licence-title">
        <h2 id="licence-title">{{ t('about.licenses.heading') }}</h2>
        <p>{{ t('about.licenses.own') }}</p>
        <ul>
          <li>
            <a :href="SOURCE" target="_blank" rel="noopener noreferrer" class="link-btn">{{ t('about.licenses.source') }}</a>
          </li>
          <li>
            <a href="/licenses/noto-sans.txt" target="_blank" class="link-btn">{{ t('about.licenses.font') }}</a>
          </li>
          <li>
            <a href="/licenses/lobe-icons.txt" target="_blank" class="link-btn">{{ t('about.licenses.icons') }}</a>
          </li>
          <li>
            <a href="/licenses/packages.txt" target="_blank" class="link-btn">{{ t('about.licenses.packages') }}</a>
          </li>
          <li v-if="decoder">
            <a :href="decoder.notice" target="_blank" class="link-btn">{{ t('about.licenses.heic') }}</a>
          </li>
        </ul>
      </section>
    </div>
  </div>
</template>

<style scoped>
.product-name {
  color: var(--navy);
  font-size: 1.125rem;
  font-weight: 700;
}
h2 {
  font-size: 1.1875rem;
  line-height: 1.35;
}
.releases > li + li {
  margin-top: 0.875rem;
  padding-top: 0.875rem;
  border-top: 1px solid var(--line);
}
.releases h3 {
  font-size: 1rem;
}
.notes {
  margin-top: 0.375rem;
  padding-left: 1.25rem;
  list-style: disc;
}
.notes > li + li {
  margin-top: 0.25rem;
}
</style>
