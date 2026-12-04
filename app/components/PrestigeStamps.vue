<script setup lang="ts">
const props = defineProps<{ stamps: readonly { completedAt: number }[] }>()

const stampCount = 10
const slots = computed(() => Array.from({ length: stampCount }, (_, index) => ({
  number: index + 1,
  position: `${index / (stampCount - 1) * 100}%`,
  stamp: props.stamps[index],
})))
const stampFormat = new Intl.DateTimeFormat('en-US', { month: 'numeric', day: 'numeric' })
// Only draw between the circles so the links stay clear of translucent stamps.
const links = Array.from({ length: stampCount - 1 }, (_, index) => {
  const top = index % 2 === 0
  return `M${index + 0.43},${top ? 0.43 : 0.57} L${index + 0.57},${top ? 0.57 : 0.43}`
}).join(' ')
</script>

<template>
  <div class="prestige-stamps">
    <ol class="prestige-path" aria-label="Prestige stamps 1 to 10" role="list">
      <li
        v-for="{ number, position, stamp } in slots"
        :key="number"
        class="prestige-stamp"
        :class="{ earned: stamp }"
        :style="{ '--stamp-position': position }"
      >
        <b>{{ number }}</b>
        <time v-if="stamp" :datetime="new Date(stamp.completedAt).toISOString()">
          {{ stampFormat.format(stamp.completedAt) }}
        </time>
        <span v-else aria-hidden="true">—</span>
      </li>
    </ol>
    <svg class="prestige-links" viewBox="0 0 9 1" preserveAspectRatio="none" aria-hidden="true">
      <path :d="links" vector-effect="non-scaling-stroke" />
    </svg>
  </div>
</template>
