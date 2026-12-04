<script setup lang="ts">
import type { CardPage } from '../utils/study'
import type { VocabularyWord } from '../utils/vocabulary'

const props = defineProps<{
  word: VocabularyWord | undefined
  page: CardPage
  lastSeen: string
  busy: boolean
  prestige: number
  completedWordCount: number | null
  waitingForWord: boolean
  cardUnavailable: boolean
  swipe: number
}>()

defineEmits<{
  page: [page: CardPage]
  replay: []
  start: []
  retry: []
}>()

const pages = [
  { number: 1, label: 'WORD' },
  { number: 2, label: 'SYNONYMS' },
  { number: 3, label: 'MEANING' },
  { number: 4, label: 'CONTEXT' },
] as const
const partsOfSpeech = computed(() => [...new Set(props.word?.senses.map(sense => sense.pos))])
const sources = computed(() => props.word?.sources.join(' · '))
</script>

<template>
  <article class="word-card" aria-label="Word card" :data-word-id="word?.id">
    <template v-if="word">
      <div class="page-indicators">
        <button
          v-for="item in pages"
          :key="item.number"
          type="button"
          :aria-label="`Page ${item.number}`"
          :aria-current="item.number === page ? 'page' : undefined"
          :disabled="busy"
          @click="$emit('page', item.number)"
        />
      </div>
      <div class="page-label">{{ pages[page - 1]?.label }}</div>
      <span aria-hidden="true" class="swipe-mark swipe-dope" :style="{ opacity: Math.max(0, swipe) }">DOPE</span>
      <span aria-hidden="true" class="swipe-mark swipe-nope" :style="{ opacity: Math.max(0, -swipe) }">NOPE</span>

      <div :key="`${word.id}-${page}`" class="card-scroll">
        <div class="card-content">
          <template v-if="page === 1">
            <div class="word-title">{{ word.word }}</div>
            <div class="word-pos">{{ partsOfSpeech.join(' · ') }}</div>
            <div v-if="word.ipa" class="word-secondary">{{ word.ipa }}</div>
          </template>
          <div v-else class="senses" :class="`senses-page-${page}`">
            <section v-for="sense in word.senses" :key="sense.senseKey" class="word-sense">
              <div v-if="partsOfSpeech.length > 1" class="word-secondary">{{ sense.pos }}</div>
              <template v-if="page === 2">
                <div v-if="sense.synonyms.length" class="sense-title">{{ sense.synonyms.join(' · ') }}</div>
                <div v-if="sense.definition" class="word-secondary definition">{{ sense.definition }}</div>
                <div v-if="!sense.synonyms.length && !sense.definition" class="word-secondary">—</div>
              </template>
              <div v-else-if="page === 3" class="sense-title" lang="ja">{{ sense.meaning }}</div>
              <template v-else>
                <div class="sense-title">{{ sense.example }}</div>
                <div class="word-secondary" lang="ja">{{ sense.translation }}</div>
                <div v-if="sense.exampleSource" class="word-secondary example-source">
                  {{ sense.exampleType === 'inspired' ? 'Inspired by ' : '' }}{{ sense.exampleSource }}
                </div>
              </template>
            </section>
          </div>
          <button
            v-if="page === 1 || page === 4"
            class="glass-button replay-button"
            type="button"
            aria-label="Replay audio"
            :disabled="busy"
            @click="$emit('replay')"
          >
            <GlassIcon name="sound" />
          </button>
        </div>
      </div>
      <footer class="card-meta">
        <div class="meta-line"><GlassIcon name="book" /><span :title="sources">From: {{ sources }}</span></div>
        <div class="meta-line"><GlassIcon name="time" /><span>Last seen: {{ lastSeen }}</span></div>
      </footer>
    </template>
    <template v-else-if="completedWordCount !== null">
      <div class="page-label completion-label">PRESTIGE COMPLETED</div>
      <div class="card-scroll completion-scroll">
        <div class="card-content">
          <div class="medal" aria-hidden="true">P{{ prestige }}</div>
          <div class="word-title completion-title">It's a Match!</div>
          <div class="word-secondary">{{ completedWordCount.toLocaleString('en-US') }} / {{ completedWordCount.toLocaleString('en-US') }} words matched</div>
          <button class="primary-button start-button" type="button" :disabled="busy" @click="$emit('start')">Start next Prestige</button>
        </div>
      </div>
    </template>
    <div v-else class="card-scroll completion-scroll">
      <div class="card-content">
        <template v-if="waitingForWord && cardUnavailable">
          <p class="word-secondary" role="alert">Reconnect to load this card.</p>
          <button class="primary-button start-button" type="button" @click="$emit('retry')">Retry</button>
        </template>
        <div v-else-if="waitingForWord" class="study-status" role="status">
          <span class="study-spinner" aria-hidden="true" />
          <p>Synchronizing…</p>
        </div>
        <p v-else class="word-secondary" lang="ja">MODEからJSONLファイルまたはテキストを登録してください。</p>
      </div>
    </div>
  </article>
</template>
