<script setup lang="ts">
import type { StudyCategory } from '../utils/study'

const props = defineProps<{
  counts: Readonly<Record<StudyCategory, number>>
  selected: StudyCategory | null
  disabled?: boolean
}>()
defineEmits<{ select: [category: StudyCategory] }>()

const categories = [
  { key: 'dope', label: 'Dope' },
  { key: 'nope', label: 'Nope' },
  { key: 'unseen', label: 'Unseen' },
] as const
const total = computed(() => props.counts.dope + props.counts.nope + props.counts.unseen)
const summary = computed(() => categories.map(({ key, label }) => `${label} ${props.counts[key].toLocaleString('en-US')}`).join(', '))

</script>

<template>
  <div class="study-progress">
    <div class="progress-categories" role="group" aria-label="Study categories">
      <button
        v-for="{ key, label } in categories"
        :key="key"
        class="progress-category"
        :class="`progress-${key}`"
        type="button"
        :aria-pressed="selected === key"
        :disabled="disabled || counts[key] === 0"
        @click="$emit('select', key)"
      >
        <span>{{ label }}</span>
        <b>{{ counts[key].toLocaleString('en-US') }}</b>
      </button>
    </div>
    <div class="progress-track" role="img" :aria-label="summary">
      <template v-if="total > 0">
        <span
          v-for="{ key } in categories"
          :key="key"
          class="progress-segment"
          :class="`progress-${key}`"
          :style="{ width: `${100 * counts[key] / total}%` }"
        />
      </template>
    </div>
  </div>
</template>
