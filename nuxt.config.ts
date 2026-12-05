import tailwindcss from '@tailwindcss/vite'

export default defineNuxtConfig({
  compatibilityDate: '2026-11-29',
  devtools: { enabled: false },
  css: ['~/assets/main.css'],
  routeRules: { '/': { prerender: true } },
  vite: {
    plugins: [tailwindcss()],
  },
  app: {
    head: {
      title: 'Tinduh',
      htmlAttrs: { lang: 'en' },
      meta: [
        { name: 'viewport', content: 'width=device-width, initial-scale=1, viewport-fit=cover' },
        { name: 'theme-color', content: '#fff9f9' },
      ],
      link: [
        { rel: 'manifest', href: '/manifest.webmanifest' },
        { rel: 'icon', type: 'image/png', sizes: '192x192', href: '/icons/tinduh-192.png' },
        { rel: 'apple-touch-icon', sizes: '180x180', href: '/icons/tinduh-180.png' },
      ],
    },
  },
})
