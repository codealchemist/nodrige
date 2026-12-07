// Companion service: runs inside the Zepp app on the phone. The watch has no
// network of its own, so every Core call goes through here: the watch asks
// over Bluetooth (zml request), this calls the Core over the home Wi-Fi.
//
// Methods the watch can ask for:
//   nodrige.view  { have }          -> GET  /watch/view
//   nodrige.state { items: [id] }   -> GET  /watch/state
//   nodrige.run   { item, op, value? } -> POST /watch/run  (value: a level's "set")
//
// Pairing: the settings page's Pair button sets `pairRequest`; this asks the
// Core (POST /watch/pair/request) and keeps the request in `pairState`
// { status: "waiting", id, secret, check, expiresAt }. The settings page
// shows the 4-digit `check`; the nodrige console (Watches) shows the same
// number and approves it. This polls the request (every POLL_MS while it
// runs, and on `pairCheck`) and on approval keeps the watch's own token in
// `token` and the console's name for it in `watchName`. `pairCancel` drops
// the request. The Core then decides which config the watch shows.
//
// Results for the settings page:
//   pairState   { status: waiting | denied | expired | done, ... }
//   pairResult  { ok, message, at }
//   testRequest -> testResult { ok, message, at }  ("Test connection")
//
// The Core address starts from app-side/defaults.local.js (scripts/defaults.mjs).
import { BaseSideService } from '@zeppos/zml/base-side'
import DEFAULTS from './defaults.local.js'

// A run waits for the integration (the Core gives it 10 s).
const TIMEOUT_MS = 8000
const RUN_TIMEOUT_MS = 15000
// Waiting for the console's approval: check every POLL_MS for POLL_FOR_MS
// (the settings page has "Check now" after that).
const POLL_MS = 2500
const POLL_FOR_MS = 5 * 60 * 1000

const NOT_PAIRED = 'Not paired. In the Zepp app, open the nodrige settings and tap Pair.'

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
      if (key === 'pairRequest') this.startPairing()
      if (key === 'pairCheck') this.checkPairing()
      if (key === 'pairCancel') this.stopPairing()
      if (key === 'testRequest') this.test()
    },

    pairState() {
      try {
        return JSON.parse(storage().getItem('pairState') || 'null')
      } catch {
        return null
      }
    },

    async startPairing() {
      this.stopPairing()
      try {
        const r = await this.send('POST', '/pair/request', {}, null)
        storage().setItem('pairState', JSON.stringify({ status: 'waiting', ...r }))
        storage().removeItem('pairResult')
        this.pollUntil = Date.now() + POLL_FOR_MS
        this.schedulePoll()
      } catch (err) {
        storage().removeItem('pairState')
        report('pairResult', false, err?.message ?? String(err))
      }
    },

    schedulePoll() {
      clearTimeout(this.pollTimer)
      if (Date.now() > (this.pollUntil ?? 0)) return
      this.pollTimer = setTimeout(() => this.checkPairing().then((waiting) => waiting && this.schedulePoll()), POLL_MS)
    },

    // true while the request still waits for the console.
    async checkPairing() {
      const st = this.pairState()
      if (st?.status !== 'waiting') return false
      let r
      try {
        r = await this.send('GET', `/pair/request/${st.id}`, null, null, { 'X-Pair-Secret': st.secret })
      } catch (err) {
        report('pairResult', false, err?.message ?? String(err))
        return true
      }
      if (r.status === 'pending') return true
      if (r.status === 'approved') {
        storage().setItem('token', JSON.stringify(r.token))
        storage().setItem('watchName', JSON.stringify(r.name))
        storage().setItem('pairState', JSON.stringify({ status: 'done' }))
        report('pairResult', true, `Paired as "${r.name}". Open nodrige on the watch.`)
      } else {
        storage().setItem('pairState', JSON.stringify({ status: r.status }))
        report('pairResult', false, r.status === 'denied' ? 'The request was denied in the console.' : 'The request expired. Tap Pair to try again.')
      }
      return false
    },

    stopPairing() {
      clearTimeout(this.pollTimer)
      const st = this.pairState()
      if (st?.status !== 'waiting') return
      storage().removeItem('pairState')
      // Withdraw it, so the console stops listing it.
      this.send('DELETE', `/pair/request/${st.id}`, null, null, { 'X-Pair-Secret': st.secret }).catch(() => {})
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
      if (!token) return Promise.reject(new Error(NOT_PAIRED))
      return this.send(method, path, body, token).catch((err) => {
        // The Core no longer knows this token: the watch was removed (or
        // re-paired from another phone) in the console. Forget it, so the
        // settings page offers Pair again instead of looking paired.
        if (err.status === 401) {
          storage().removeItem('token')
          storage().removeItem('watchName')
          storage().removeItem('pairState')
          report('pairResult', false, 'This watch was removed in the nodrige console. Tap Pair to pair it again.')
          throw new Error(NOT_PAIRED)
        }
        throw err
      })
    },

    async send(method, path, body, token, extraHeaders = {}) {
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
            ...extraHeaders,
          },
          ...(body && { body: JSON.stringify(body) }),
        })
      } catch (err) {
        // No answer at all: wrong address, phone off the home Wi-Fi, or a
        // certificate the phone doesn't trust (see the README's plain-HTTP port).
        const hint = url.startsWith('https:')
          ? " The Zepp app may not trust the Core's certificate: try the watch's plain-HTTP address (http://<pi>:7080)."
          : ''
        throw new Error(`Can't reach ${url} (${err?.message ?? err}).${hint}`)
      }
      let data = {}
      try {
        data = typeof res.body === 'string' ? JSON.parse(res.body || '{}') : res.body ?? {}
      } catch {}
      if (res.status >= 400) throw Object.assign(new Error(data.error || `The Core answered ${res.status}`), { status: res.status })
      return data
    },

    onRequest(req, res) {
      const p = req.params ?? {}
      let call
      if (req.method === 'nodrige.view') call = this.callCore('GET', `/view${p.have ? `?have=${encodeURIComponent(p.have)}` : ''}`)
      else if (req.method === 'nodrige.state') call = this.callCore('GET', `/state?items=${encodeURIComponent((p.items ?? []).join(','))}`)
      else if (req.method === 'nodrige.run') call = this.callCore('POST', '/run', { item: p.item, op: p.op, ...(typeof p.value === 'number' && { value: p.value }) })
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
