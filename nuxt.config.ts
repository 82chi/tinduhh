import tailwindcss from '@tailwindcss/vite'
import { createHash } from 'node:crypto'
import type { Plugin } from 'vite'

function offlineAssets(): Plugin {
  return {
    name: 'tinduh-offline-assets',
    apply: 'build',
    generateBundle(_options, bundle) {
      const files = Object.keys(bundle).filter(file => /^_nuxt\/[\w.-]+\.(?:js|css)$/u.test(file)).sort()
      if (!files.length) return
      const version = createHash('sha256').update(files.join('\n')).digest('hex').slice(0, 16)
      this.emitFile({ type: 'asset', fileName: '_nuxt/tinduh-offline-assets.json',
        source: JSON.stringify({ version, assets: files.map(file => '/' + file) }) })
    },
  }
}

export default defineNuxtConfig({
  compatibilityDate: '2026-11-29',
  devtools: { enabled: false },
  experimental: { payloadExtraction: false, appManifest: false },
  css: ['~/assets/main.css'],
  routeRules: { '/': { prerender: true }, '/tinduh-sw.js': { headers: { 'Cache-Control': 'no-cache' } } },
  vite: {
    plugins: [tailwindcss(), offlineAssets()],
  },
  app: {
    head: {
      title: 'Tinduh',
      htmlAttrs: { lang: 'en' },
      meta: [
        { name: 'tinduh-build', content: (process.env.TINDUH_BUILD_ID ?? process.env.VERCEL_GIT_COMMIT_SHA)?.slice(0, 12) ?? 'offline-local' },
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
