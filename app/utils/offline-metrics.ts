const key = 'tinduh.offline.metrics.v1'
type Event = 'ready-cache' | 'ready-server' | 'ready-login' | 'resume' | 'bootstrap-failed' |
  'sync-ok' | 'sync-failed' | 'retry' | 'recovered' | 'offline-ready' | 'download-ok' | 'download-failed' | 'vote'

export function recordOfflineMetric(event: Event, duration?: number, pending?: number, syncId?: string, status?: number, stage?: string) {
  try {
    const samples = JSON.parse(localStorage.getItem(key) ?? '[]')
    const launch = matchMedia('(display-mode: standalone)').matches ? 'pwa' :
      document.referrer && new URL(document.referrer).origin === 'https://nectellar.vercel.app' ? 'nectellar' : 'unknown'
    const build = document.querySelector<HTMLMetaElement>('meta[name="tinduh-build"]')?.content
    const entry = { event, at: Date.now(), ms: duration === undefined ? undefined : Math.round(duration),
      pending, syncId, status, stage, launch, build }
    localStorage.setItem(key, JSON.stringify([...(Array.isArray(samples) ? samples.slice(-63) : []), entry]))
  } catch { /* diagnostics never block learning */ }
}
