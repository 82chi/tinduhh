<script setup lang="ts">
import type { StudyCategory } from '../utils/study'

const props = defineProps<{
  counts: Readonly<Record<StudyCategory, number>> | null
  selected: StudyCategory | null
  disabled?: boolean
}>()
defineEmits<{ select: [category: StudyCategory] }>()

const categories = [
  { key: 'dope', label: 'Dope' },
  { key: 'nope', label: 'Nope' },
  { key: 'unseen', label: 'Unseen' },
] as const
const total = computed(() => props.counts ? props.counts.dope + props.counts.nope + props.counts.unseen : 0)
const summary = computed(() => {
  const counts = props.counts
  return counts ? categories.map(({ key, label }) => `${label} ${counts[key].toLocaleString('en-US')}`).join(', ') : 'Study totals pending'
})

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
        :disabled="disabled || !counts || counts[key] === 0"
        @click="$emit('select', key)"
      >
        <span>{{ label }}</span>
        <b>{{ counts ? counts[key].toLocaleString('en-US') : '—' }}</b>
      </button>
    </div>
    <div class="progress-track" role="img" :aria-label="summary">
      <template v-if="counts && total > 0">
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
