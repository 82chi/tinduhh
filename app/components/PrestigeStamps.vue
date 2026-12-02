<script setup lang="ts">
const props = defineProps<{
  stamps: readonly { completedAt: number }[]
  completedCount: number
  round: number
}>()

const stampsPerPage = 5
const pageCount = 4
const pages = computed(() => Array.from({ length: pageCount }, (_, index) => {
  const first = index * stampsPerPage + 1
  return {
    label: `Prestige ${first}–${first + stampsPerPage - 1}`,
    slots: Array.from({ length: stampsPerPage }, (_, offset) => {
      const number = first + offset
      return { number, stamp: number <= props.completedCount ? props.stamps[number - 1] : undefined }
    }),
  }
}))
const stampFormat = new Intl.DateTimeFormat('en-US', { month: 'numeric', day: 'numeric' })
const latestPage = computed(() =>
  Math.min(pageCount - 1, Math.floor(Math.max(0, props.completedCount - 1) / stampsPerPage)),
)
const page = ref(latestPage.value)
const track = ref<HTMLElement | null>(null)
let resize: ResizeObserver | undefined

function showPage(index: number) {
  page.value = Math.max(0, Math.min(pageCount - 1, index))
  if (track.value) track.value.scrollLeft = page.value * track.value.clientWidth
}

function readPage() {
  const element = track.value
  if (element?.clientWidth) {
    page.value = Math.max(0, Math.min(pageCount - 1, Math.round(element.scrollLeft / element.clientWidth)))
  }
}

watch(latestPage, showPage, { flush: 'post' })
onMounted(() => {
  showPage(latestPage.value)
  if (track.value) {
    resize = new ResizeObserver(() => showPage(page.value))
    resize.observe(track.value)
  }
})
onUnmounted(() => resize?.disconnect())
</script>

<template>
  <div role="group" aria-label="Prestige stamps">
    <div class="prestige-heading">
      <strong>PRESTIGE {{ completedCount }}</strong>
      <div class="prestige-pager" role="group" aria-label="Prestige stamp pages">
        <button
          v-for="(item, index) in pages"
          :key="item.label"
          type="button"
          :aria-label="item.label"
          :aria-current="page === index ? 'page' : undefined"
          @click="showPage(index)"
        />
      </div>
      <span>ROUND {{ round }}</span>
    </div>
    <div class="prestige-stamps">
      <div
        ref="track"
        class="prestige-stamp-track"
        tabindex="0"
        aria-label="Swipe to browse Prestige stamps"
        @scroll.passive="readPage"
        @keydown.left.prevent="showPage(page - 1)"
        @keydown.right.prevent="showPage(page + 1)"
      >
        <div
          v-for="(item, index) in pages"
          :key="item.label"
          class="prestige-stamp-page"
          role="group"
          :aria-label="item.label"
          :aria-hidden="page !== index"
        >
          <div
            v-for="{ number, stamp } in item.slots"
            :key="number"
            class="prestige-stamp"
            :class="{ earned: stamp }"
          >
            <b>{{ number }}</b>
            <time v-if="stamp" :datetime="new Date(stamp.completedAt).toISOString()">{{ stampFormat.format(stamp.completedAt) }}</time>
            <span v-else aria-hidden="true">—</span>
          </div>
        </div>
      </div>
    </div>
  </div>
</template>
