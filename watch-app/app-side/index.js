// Companion service: runs inside the Zepp app on the phone. The watch has no
// network of its own, so every Core call goes through here: the watch asks
// over Bluetooth (zml request), this calls the Core over the home Wi-Fi.
//
// Methods the watch can ask for:
//   nodrige.view  { have }          -> GET  /watch/view
//   nodrige.state { items: [id] }   -> GET  /watch/state
//   nodrige.run   { item, op }      -> POST /watch/run
//
// Pairing: the watch is added in the nodrige console (Watches), which shows
// a 6-digit code. The settings page (setting/index.js) stores what's typed
// in `pairCode`; this trades it for the watch's own token (POST /watch/pair)
// and keeps that in `token`, with the console's name for it in `watchName`.
// The Core then decides which config the watch shows.
//
// Results for the settings page:
//   pairCode    -> pairResult { ok, message, at }
//   testRequest -> testResult { ok, message, at }  ("Test connection")
//
// The Core address starts from app-side/defaults.local.js (scripts/defaults.mjs).
import { BaseSideService } from '@zeppos/zml/base-side'
import DEFAULTS from './defaults.local.js'

// A run waits for the integration (the Core gives it 10 s).
const TIMEOUT_MS = 8000
const RUN_TIMEOUT_MS = 15000

const storage = () => settings.settingsStorage

function setting(key, fallback = '') {
  const v = storage().getItem(key)
  if (v === undefined || v === null || v === '') return fallback
  // Text settings are JSON strings (setting/index.js); a bare value is read as is.
  try {
    const parsed = JSON.parse(v)
    return typeof parsed === 'string' ? parsed.trim() : String(v).trim()
  } catch {
    return String(v).trim()
  }
}

const coreUrl = () => setting('coreUrl', DEFAULTS.coreUrl).replace(/\/+$/, '')
const report = (key, ok, message) => storage().setItem(key, JSON.stringify({ ok, message, at: Date.now() }))

AppSideService(
  BaseSideService({
    onInit() {
      this.log('nodrige side service started')
    },

    onSettingsChange({ key }) {
      if (key === 'pairCode') this.pair()
      if (key === 'testRequest') this.test()
    },

    async pair() {
      const code = setting('pairCode').replace(/\D/g, '')
      if (!code) return
      if (code.length !== 6) return report('pairResult', false, 'The code has 6 digits.')
      try {
        const data = await this.send('POST', '/pair', { code }, null)
        storage().setItem('token', JSON.stringify(data.token))
        storage().setItem('watchName', JSON.stringify(data.name))
        report('pairResult', true, `Paired as "${data.name}".`)
      } catch (err) {
        report('pairResult', false, err?.message ?? String(err))
      } finally {
        storage().removeItem('pairCode')
      }
    },

    test() {
      if (!setting('token')) return report('testResult', false, 'Pair the watch first.')
      this.callCore('GET', '/view')
        .then((v) => {
          const n = (v.items ?? []).length
          report('testResult', true, `Connected. The watch shows "${v.name}" (${n} item${n === 1 ? '' : 's'}).`)
        })
        .catch((err) => report('testResult', false, err?.message ?? String(err)))
    },

    // A Core call with the watch's token.
    callCore(method, path, body) {
      const token = setting('token')
      if (!token) return Promise.reject(new Error('Not paired. Open the nodrige settings in the Zepp app.'))
      return this.send(method, path, body, token)
    },

    async send(method, path, body, token) {
      const url = coreUrl()
      if (!url) throw new Error('Set the Core address in the app settings')
      let res
      try {
        res = await this.fetch({
          url: `${url}/watch${path}`,
          method,
          timeout: method === 'POST' && path === '/run' ? RUN_TIMEOUT_MS : TIMEOUT_MS,
          headers: {
            ...(token && { Authorization: `Bearer ${token}` }),
            ...(body && { 'Content-Type': 'application/json' }),
          },
          ...(body && { body: JSON.stringify(body) }),
        })
      } catch (err) {
        // No answer at all: wrong address, phone off the home Wi-Fi, or a
        // certificate the phone doesn't trust (see the README's plain-HTTP port).
        throw new Error(`Can't reach ${url} (${err?.message ?? err})`)
      }
      let data = {}
      try {
        data = typeof res.body === 'string' ? JSON.parse(res.body || '{}') : res.body ?? {}
      } catch {}
      if (res.status >= 400) throw new Error(data.error || `The Core answered ${res.status}`)
      return data
    },

    onRequest(req, res) {
      const p = req.params ?? {}
      let call
      if (req.method === 'nodrige.view') call = this.callCore('GET', `/view${p.have ? `?have=${encodeURIComponent(p.have)}` : ''}`)
      else if (req.method === 'nodrige.state') call = this.callCore('GET', `/state?items=${encodeURIComponent((p.items ?? []).join(','))}`)
      else if (req.method === 'nodrige.run') call = this.callCore('POST', '/run', { item: p.item, op: p.op })
      else return res(`Unknown method ${req.method}`)
      call
        .then((data) => res(null, data))
        .catch((err) => {
          this.error(`${req.method} failed`, err?.message ?? err)
          res(null, { error: err?.message ?? String(err) })
        })
    },

    onRun() {},
    onDestroy() {},
  }),
)
