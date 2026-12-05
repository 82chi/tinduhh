<script setup lang="ts">
defineProps<{
  name: 'sound' | 'mute' | 'book' | 'time' | 'mode' | 'nope' | 'dope' | 'rewind' | 'account' | 'invite' | 'members' | 'import' | 'signout' | 'chevron' | 'arrow-left'
}>()
</script>

<template>
  <svg class="glass-icon" viewBox="0 0 24 24" aria-hidden="true" focusable="false">
    <template v-if="name === 'sound' || name === 'mute'">
      <path d="M11 5 6 9H3v6h3l5 4V5Z" />
      <path v-if="name === 'sound'" d="M15 8a6 6 0 0 1 0 8m3-11a10 10 0 0 1 0 14" />
      <path v-else d="m16 9 6 6m0-6-6 6" />
    </template>
    <path v-else-if="name === 'book'" d="M12 7C8 4 5 4 3 5v14c4-1 6 0 9 2 3-2 5-3 9-2V5c-2-1-5-1-9 2Zm0 0v14" />
    <template v-else-if="name === 'time'">
      <circle cx="12" cy="12" r="9" />
      <path d="M12 7v5l3 2" />
    </template>
    <template v-else-if="name === 'mode'">
      <rect x="3" y="3" width="7" height="7" rx="2" />
      <rect x="14" y="3" width="7" height="7" rx="2" />
      <rect x="3" y="14" width="7" height="7" rx="2" />
      <path d="M17.5 14v7M14 17.5h7" />
    </template>
    <path v-else-if="name === 'nope'" d="m6 6 12 12M18 6 6 18" stroke-width="2.8" />
    <path v-else-if="name === 'dope'" d="M20.8 4.6a5.5 5.5 0 0 0-7.8 0L12 5.7l-1.1-1.1a5.5 5.5 0 0 0-7.8 7.8L12 21l8.8-8.6a5.5 5.5 0 0 0 0-7.8Z" fill="currentColor" stroke="none" />
    <path v-else-if="name === 'account'" d="M12 12a4 4 0 1 0 0-8 4 4 0 0 0 0 8Zm-7 8a7 7 0 0 1 14 0" />
    <path v-else-if="name === 'invite'" d="M10 12a4 4 0 1 0 0-8 4 4 0 0 0 0 8Zm-7 8a7 7 0 0 1 13-3m4-9v6m-3-3h6" />
    <path v-else-if="name === 'members'" d="M9 12a4 4 0 1 0 0-8 4 4 0 0 0 0 8Zm-7 8a7 7 0 0 1 14 0m1-15a4 4 0 0 1 0 7m2 2a6 6 0 0 1 3 6" />
    <path v-else-if="name === 'import'" d="M6 21V3h8l4 4v14H6Zm8-18v5h4m-6 9v-6m-3 3 3-3 3 3" />
    <path v-else-if="name === 'signout'" d="M11 4H4v16h7m-2-8h12m-4-4 4 4-4 4" />
    <path v-else-if="name === 'chevron'" d="m9 6 6 6-6 6" />
    <path v-else-if="name === 'arrow-left'" d="M20 12H4m7-7-7 7 7 7" />
    <path v-else d="M3 11a9 9 0 1 1 3 7M3 4v7h7" />
  </svg>
</template>
