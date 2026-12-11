// The one page: a config's menu (or one folder of it) as a list of tiles.
// The home page fetches the menu from the Core; a folder opens this same page
// again with the folder's id, and the watch's Back button returns.
//
// Tiles by kind (WatchItem.kind, see core-server-poc/src/watch), each with
// the item's panel icon (assets/common.r/icons, scripts/icons.py) when the
// app has it:
//   task    tap runs it (twice when the item asks to confirm)
//   switch  tap toggles; tinted, and "On", when on
//   level   a row with its value; tap opens its own page: a tall slider
//           (drag or tap to set it), with - and + (a fifth of the range)
//   player  a "now playing" card: song and artist on one large line each
//           (a longer one scrolls), then << > || >>, then (on its page)
//           a button that opens the watch's Audio Control (openAudio). Its page has the time left of
//           the logo and the date right of it. The
//           tasks and switches next to it (Spotify's Like, Skip & drop)
//           become one row of icon buttons under it.
//   folder  tap opens it
//
// Pinned: when the screen goes off, the watch would close the app and wake
// to the watch face; setWakeUpRelaunch reopens it on the same page instead
// (the Back button still leaves). The menu is kept in localStorage so a
// reopened page draws at once, then checks with the Core as usual.
//
// Taps only count on an awake, visible page: the touch that wakes the
// screen (or that the screen catches while it comes on) must not press the
// button under it. A tap needs its own press (CLICK_DOWN) while the page is
// awake and at least WAKE_GRACE_MS after it woke or opened; then its release
// (CLICK_UP) runs it. onPause (screen off, another page on top) blocks taps
// and stops polling; onResume starts both again.
//
// While a page is on top it reads its switches, levels and players every
// POLL_MS, and stops as soon as it's left or closed: the app costs nothing
// when it isn't on screen.
import { BasePage } from '@zeppos/zml/base-page'
import { createWidget, deleteWidget, getTextLayout, widget, prop, align, text_style, event } from '@zos/ui'
import { push, launchApp } from '@zos/router'
import { showToast } from '@zos/interaction'
import { px } from '@zos/utils'
import {
  setWakeUpRelaunch,
  setPageBrightTime,
  resetPageBrightTime,
  pauseDropWristScreenOff,
  resetDropWristScreenOff,
} from '@zos/display'
import { localStorage } from '@zos/storage'
import { setScrollLock } from '@zos/page'
import { Time } from '@zos/sensor'
import { ICONS } from './icons'

const POLL_MS = 4000
const CONFIRM_MS = 3000
const WAKE_GRACE_MS = 700
const TAP_MS = 1500 // a press held longer than this isn't a tap
const W = 480
const TILE_W = 380
const X = (W - TILE_W) / 2
const GAP = 12
const ROW_H = 96
const R = 30

// The console's dark colours (web-console/src/styles.css).
const C = {
  bg: 0x000000,
  tile: 0x1a2028,
  press: 0x2c3540,
  card: 0x10151b,
  on: 0x0f3d33,
  onText: 0x34d399,
  accent: 0x2dd4bf,
  accentPress: 0x5eead4,
  danger: 0x7f1d1d,
  dim: 0x8592a3,
  text: 0xffffff,
  track: 0x2c3540,
  spotify: 0x1ed760,
}
const READABLE = { switch: true, level: true, player: true }

// Song and artist scroll a character every TICK_MS, holding HOLD_MS at the
// start and at the end.
const TICK_MS = 280
const HOLD_MS = 2000
// On the Spotify page the screen stays on while a long song or artist makes
// its first pass (to its end, plus HOLD_MS there) and while an action runs
// (plus AFTER_RUN_MS). AWAKE_CAP_MS bounds any one reason, in case its end
// never comes.
const AFTER_RUN_MS = 2000
const AWAKE_CAP_MS = 60000

// The widest box (x, w) of height h at y, with corners of radius r, that
// stays EDGE px inside the round screen, up to MAX_W wide: its far corner's
// arc is what touches the circle.
const EDGE = 8
const MAX_W = 440
function span(y, h, r) {
  const far = Math.max(Math.abs(y + r - W / 2), Math.abs(y + h - r - W / 2))
  const reach = W / 2 - EDGE - r
  const half = far < reach ? r + Math.sqrt(reach * reach - far * far) : TILE_W / 2
  const w = 2 * Math.floor(Math.min(MAX_W, 2 * half) / 2)
  return { x: (W - w) / 2, w }
}

// The watch's own "Audio Control" app (phone or watch, remembered): the way
// to the phone's volume. It isn't among Zepp OS's documented system apps;
// its ID was found on the T-Rex 3. Opening nodrige again within RETURN_MS
// comes back to the page that opened it.
const AUDIO_CONTROL_APP = 82
const RETURN_MS = 10 * 60 * 1000

const DAYS = ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun']
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']

const icon = (name) => (name && ICONS.has(name) ? `icons/${name}.png` : null)

function findFolder(items, id) {
  for (const it of items ?? []) {
    if (it.id === id) return it
    const hit = it.kind === 'folder' ? findFolder(it.children, id) : null
    if (hit) return hit
  }
  return null
}

Page(
  BasePage({
    state: {
      folderId: null,
      levelId: null,
      token: 0,
      tiles: {}, // item id -> { kind, update(state) }
      tickers: [],
      tickTimer: null,
      // The player's play-time line ({ step }), moved on every second.
      progress: null,
      progTimer: null,
      // Keeping the screen on (Spotify page): reason -> until (ms), the
      // timer that ends the latest, and whether this page does it at all.
      awake: {},
      awakeTimer: null,
      keepsAwake: false,
      timer: null,
      y: 0,
      widgets: [],
    },

    onInit(params) {
      let p = {}
      try {
        p = params ? JSON.parse(params) : {}
      } catch {}
      this.state.folderId = p.folder ?? null
      this.state.levelId = p.level ?? null
      try {
        setWakeUpRelaunch({ relaunch: true })
      } catch {}
      // Pages stack up as folders open: only the top one polls.
      const g = getApp()._options.globalData
      g.pageStack = g.pageStack ?? []
      this.state.token = Date.now() + Math.random()
      g.pageStack.push(this.state.token)
      // Reopened after the screen woke (setWakeUpRelaunch) counts as waking.
      this.state.awakeAt = Date.now()
      this.state.paused = false
      try {
        this.state.time = new Time()
        this.state.time.onPerMinute(() => this.tick())
      } catch {}
    },

    build() {
      const g = getApp()._options.globalData
      if (!g.view) {
        try {
          g.view = JSON.parse(localStorage.getItem('view', '') || 'null')
        } catch {}
      }
      if ((this.state.folderId || this.state.levelId) && g.view && g.fresh) return this.draw(g.view)
      // The kept menu first (reopened after the screen woke), then the Core's.
      if (g.view) this.draw(g.view)
      else this.header('nodrige', 'Loading…')
      if (!this.state.folderId && !this.state.levelId) this.returnFromAudio()
      this.request({ method: 'nodrige.view', params: { have: g.view?.tag } }, { timeout: 10000 })
        .then((v) => {
          if (v?.error) return g.view ? this.status(v.error) : this.fail(v.error)
          g.fresh = true
          if (v?.unchanged) return
          g.view = v
          try {
            localStorage.setItem('view', JSON.stringify(v))
          } catch {}
          this.draw(g.view)
        })
        .catch((err) => (g.view ? this.status('No answer from the phone') : this.fail(`No answer from the phone (${err?.message ?? err})`)))
    },

    onPause() {
      this.state.paused = true
      this.state.dragging = false
      this.stopPolling()
      this.stopTickers()
      this.releaseScreen()
    },

    onResume() {
      // Back on this page from Audio Control: no need to come back again.
      if (this.state.folderId) try { localStorage.setItem('returnTo', '') } catch {}
      this.tick()
      this.state.paused = false
      this.state.awakeAt = Date.now()
      if (Object.keys(this.state.tiles).length) this.startPolling()
      this.startTickers()
    },

    // The header's time and date, if this page shows them. The hour follows
    // the watch's 12/24 h setting.
    tick() {
      const c = this.state.clock
      const t = this.state.time
      if (!c || !t) return
      try {
        c.time.setProperty(prop.TEXT, `${t.getFormatHour()}:${String(t.getMinutes()).padStart(2, '0')}`)
        c.date.setProperty(prop.TEXT, `${DAYS[t.getDay() - 1] ?? ''} ${t.getDate()}`)
      } catch {}
    },

    // May a touch start a tap now?
    awake() {
      return !this.state.paused && Date.now() - (this.state.awakeAt ?? 0) >= WAKE_GRACE_MS
    },

    // Returns attach(...widgets): CLICK_DOWN / CLICK_UP on any of them call
    // onTap only for a press that started on an awake page (see the top of
    // this file). One press state for all of a button's widgets.
    tappable(onTap) {
      let downAt = 0
      const down = () => {
        downAt = this.awake() ? Date.now() : 0
      }
      const up = () => {
        const ok = downAt && !this.state.paused && Date.now() - downAt < TAP_MS
        downAt = 0
        if (ok) onTap()
      }
      return (...ws) => {
        for (const w of ws) {
          if (!w) continue
          w.addEventListener(event.CLICK_DOWN, down)
          w.addEventListener(event.CLICK_UP, up)
        }
      }
    },

    onDestroy() {
      this.stopPolling()
      this.stopTickers()
      this.releaseScreen()
      const g = getApp()._options.globalData
      g.pageStack = (g.pageStack ?? []).filter((t) => t !== this.state.token)
    },

    // --- Drawing --------------------------------------------------------------

    clear() {
      for (const w of this.state.widgets) {
        try {
          deleteWidget(w)
        } catch {}
      }
      this.stopTickers()
      this.state.tickers = []
      this.state.progress = null
      this.state.keepsAwake = false
      this.releaseScreen()
      this.state.widgets = []
      this.state.tiles = {}
      this.state.y = 0
    },

    add(type, opts) {
      const w = createWidget(type, opts)
      this.state.widgets.push(w)
      return w
    },

    text(y, h, s, { size = 28, color = C.text, x = X, w = TILE_W, wrap = false, left = false, right = false } = {}) {
      return this.add(widget.TEXT, {
        x: px(x), y: px(y), w: px(w), h: px(h),
        text: s, text_size: px(size), color,
        align_h: left ? align.LEFT : right ? align.RIGHT : align.CENTER_H, align_v: align.CENTER_V,
        text_style: wrap ? text_style.WRAP : text_style.ELLIPSIS,
      })
    },

    // One line of text that scrolls when it's too long for its box: it shows
    // only the part that fits (never an ellipsis), holds HOLD_MS, slides a
    // character at a time (TICK_MS) until the end shows, holds HOLD_MS
    // there, and starts again. Done here in a plain text: the watch's own
    // marquee style left the text blank on the T-Rex 3. It stops while the
    // page is hidden (stopTickers / startTickers). Returns { set(text) }.
    ticker(y, h, { size, color = C.text, x = X, w = TILE_W } = {}) {
      const wd = this.text(y, h, '', { x, w, size, color })
      const tk = { text: '', i: 0, holdUntil: 0, long: false, firstPass: false }
      const key = `ticker${this.state.tickers.length}`
      // Asked for its width in a box as wide as the line, the watch reports
      // at most that width: ask for it in a very wide box instead, then how
      // many lines it wraps to at the line's width (more than one: too long;
      // a single word can't wrap, so this comes second), then guess from its
      // length.
      const fits = (t, width) => {
        if (typeof getTextLayout === 'function') {
          try {
            const l = getTextLayout(t, { text_size: px(size), text_width: px(4000), wrapped: 0 })
            if (l && typeof l.width === 'number' && l.width > 0 && l.width < px(4000)) return l.width <= px(width)
          } catch {}
          try {
            const l = getTextLayout(t, { text_size: px(size), text_width: px(width), wrapped: 1 })
            if (l && typeof l.rows === 'number' && l.rows > 0) return l.rows <= 1
          } catch {}
        }
        return t.length * size * 0.56 <= width // no layout API: a rough guess
      }
      // A little short of the box, so the watch never has to cut it.
      const room = w - 8
      // The longest part from character i on that fits.
      const part = (i) => {
        const t = tk.text
        let lo = 1
        let hi = t.length - i
        while (lo < hi) {
          const mid = Math.ceil((lo + hi) / 2)
          if (fits(t.slice(i, i + mid), room)) lo = mid
          else hi = mid - 1
        }
        return t.slice(i, i + lo)
      }
      const show = () => wd.setProperty(prop.TEXT, tk.long ? part(tk.i) : tk.text)
      tk.step = () => {
        if (!tk.long || Date.now() < tk.holdUntil) return
        if (fits(tk.text.slice(tk.i), room)) {
          // The end shows: after its hold, back to the start (and hold).
          if (tk.atEnd) {
            // Its first pass is done: the screen needn't stay on for it.
            if (tk.firstPass) {
              tk.firstPass = false
              this.holdScreen(key, 0)
            }
            Object.assign(tk, { i: 0, atEnd: false, holdUntil: Date.now() + HOLD_MS })
          } else {
            Object.assign(tk, { atEnd: true, holdUntil: Date.now() + HOLD_MS })
            return
          }
        } else {
          // Never stop on a space: a part that starts with one is measured
          // without it, and would be cut.
          tk.i++
          while (tk.text[tk.i] === ' ' && tk.i < tk.text.length - 1) tk.i++
        }
        show()
      }
      this.state.tickers.push(tk)
      return {
        set: (t) => {
          t = String(t ?? '')
          if (t === tk.text) return
          Object.assign(tk, { text: t, i: 0, atEnd: false, holdUntil: Date.now() + HOLD_MS })
          tk.long = !fits(t, w)
          tk.firstPass = tk.long
          this.holdScreen(key, tk.long ? AWAKE_CAP_MS : 0)
          show()
          this.startTickers()
        },
      }
    },

    // Keeps the screen on for `ms` more for `reason` (0: that reason is done).
    // The screen stays on until the latest reason ends, then the normal
    // timeout applies again. Only on a page that asks for it (keepsAwake).
    holdScreen(reason, ms) {
      if (!this.state.keepsAwake) return
      const now = Date.now()
      if (ms > 0) this.state.awake[reason] = now + Math.min(ms, AWAKE_CAP_MS)
      else delete this.state.awake[reason]
      for (const k of Object.keys(this.state.awake)) if (this.state.awake[k] <= now) delete this.state.awake[k]
      const until = Math.max(0, ...Object.values(this.state.awake))
      if (this.state.awakeTimer) clearTimeout(this.state.awakeTimer)
      this.state.awakeTimer = null
      if (until <= now) return this.releaseScreen()
      const left = Math.max(1000, until - now)
      this.state.screenHeld = true
      try {
        setPageBrightTime({ brightTime: left })
      } catch {}
      try {
        pauseDropWristScreenOff({ duration: left })
      } catch {}
      this.state.awakeTimer = setTimeout(() => {
        this.state.awakeTimer = null
        this.holdScreen('', 0)
      }, until - now)
    },

    releaseScreen() {
      if (this.state.awakeTimer) clearTimeout(this.state.awakeTimer)
      this.state.awakeTimer = null
      const was = Object.keys(this.state.awake).length > 0 || this.state.screenHeld
      this.state.awake = {}
      this.state.screenHeld = false
      if (!was) return
      try {
        resetPageBrightTime()
      } catch {}
      try {
        resetDropWristScreenOff()
      } catch {}
    },

    // The page's moving parts: long texts (tickers) and the play-time line.
    startTickers() {
      if (this.state.paused) return
      if (!this.state.progTimer && this.state.progress) {
        this.state.progTimer = setInterval(() => this.state.progress?.step(), 1000)
      }
      if (this.state.tickTimer || !this.state.tickers.some((t) => t.long)) return
      this.state.tickTimer = setInterval(() => this.state.tickers.forEach((t) => t.step()), TICK_MS)
    },

    stopTickers() {
      if (this.state.tickTimer) clearInterval(this.state.tickTimer)
      if (this.state.progTimer) clearInterval(this.state.progTimer)
      this.state.tickTimer = null
      this.state.progTimer = null
    },

    // An image, centred in the box (x, y, w, h); size is the image's own.
    img(src, x, y, w, h, size) {
      const at = { x: px(x + (w - size) / 2), y: px(y + (h - size) / 2), w: px(size), h: px(size) }
      const im = this.add(widget.IMG, { ...at, src })
      return { im, set: (s) => im.setProperty(prop.MORE, { ...at, src: s }) }
    },

    rect(x, y, w, h, color, radius = R) {
      const r = this.add(widget.FILL_RECT, { x: px(x), y: px(y), w: px(w), h: px(h), radius: px(radius), color })
      return { r, set: (c, ww = w) => r.setProperty(prop.MORE, { x: px(x), y: px(y), w: px(Math.max(1, ww)), h: px(h), radius: px(radius), color: c }) }
    },

    // A tappable rounded box. The widgets passed in `on` take taps too. It
    // flashes when tapped. Returns { setColor }.
    button(x, y, w, h, color, onTap, { press = C.press, radius = R } = {}) {
      let base = color
      const box = this.rect(x, y, w, h, color, radius)
      const tap = () => {
        box.set(press)
        setTimeout(() => box.set(base), 160)
        onTap()
      }
      const attach = this.tappable(tap)
      attach(box.r)
      return {
        on: attach,
        setColor: (c) => {
          base = c
          box.set(c)
        },
      }
    },

    // A full-width row: icon, label, and something on the right (text or a
    // chevron). Returns setters.
    row(it, color, onTap, right) {
      const y = this.state.y
      const b = this.button(X, y, TILE_W, ROW_H, color, onTap)
      const src = icon(it.icon)
      const lx = src ? X + 92 : X + 32
      const ic = src ? this.img(src, X + 22, y, 56, ROW_H, 48) : null
      const label = this.text(y, ROW_H, it.label, { x: lx, w: X + TILE_W - lx - 96, size: 30, left: true })
      let side = null
      if (right === 'chevron') side = this.img('icons/ui_chevron.png', X + TILE_W - 64, y, 40, ROW_H, 32)
      else if (right !== undefined) side = this.text(y, ROW_H, right, { x: X + TILE_W - 100, w: 76, size: 24, color: C.dim })
      b.on(...[ic?.im, label, side?.im ?? side].filter(Boolean))
      this.state.y += ROW_H + GAP
      return {
        setColor: b.setColor,
        setIcon: (s) => ic?.set(s),
        setRight: (s, color = C.dim) => {
          side?.setProperty?.(prop.TEXT, s)
          side?.setProperty?.(prop.COLOR, color)
        },
      }
    },

    // At the top centre: the logo (nodrige's, or a folder's own icon, e.g.
    // Spotify's). mode:
    //   'logo'     the home page: the logo alone, a status line under it
    //   'compact'  the player's page: the logo stands for the title
    //   'title'    the logo, then the title close above the first tile; the
    //              status ("…", errors) shows in the title's place
    header(title, sub, { logo = 'logo.png', mode = 'title' } = {}) {
      this.stopPolling()
      this.clear()
      this.state.title = null
      this.state.clock = null
      const size = logo === 'logo.png' ? 56 : 48
      if (mode === 'compact') {
        // The time left of the logo, the date right of it, as large as fits:
        // a little lower than the logo alone would sit, where the circle is
        // wider (about x 112 to 368 at the text's top).
        const ly = 30
        this.add(widget.IMG, { x: px((W - size) / 2), y: px(ly), w: px(size), h: px(size), src: logo })
        const gap = 10
        const edge = 104
        this.state.clock = {
          time: this.text(ly - 8, size + 16, '', { x: edge, w: (W - size) / 2 - gap - edge, size: 34, right: true }),
          date: this.text(ly - 8, size + 16, '', { x: (W + size) / 2 + gap, w: W - edge + 10 - (W + size) / 2 - gap, size: 28, color: C.dim, left: true }),
        }
        this.tick()
        this.state.status = this.text(ly + size, 20, sub ?? '', { size: 16, color: C.dim })
        this.state.y = ly + size + 22
        return
      }
      if (mode === 'logo') {
        this.add(widget.IMG, { x: px((W - size) / 2), y: px(18), w: px(size), h: px(size), src: logo })
        this.state.status = this.text(18 + size, 22, sub ?? '', { size: 18, color: C.dim })
        this.state.y = 18 + size + 24
        return
      }
      this.add(widget.IMG, { x: px((W - size) / 2), y: px(12), w: px(size), h: px(size), src: logo })
      this.state.title = title
      this.state.status = this.text(12 + size, 38, sub || title, { size: 30, color: sub ? C.dim : C.text })
      this.state.y = 12 + size + 38 + 8
    },

    fail(message) {
      this.header('nodrige', '', { mode: 'logo' })
      this.text(150, 180, message, { size: 26, color: C.text, wrap: true })
      this.state.y = 350
      this.row({ label: 'Retry' }, C.tile, () => this.build())
    },

    draw(view) {
      if (this.state.levelId) {
        const lv = findFolder(view.items, this.state.levelId)
        if (lv) return this.drawLevelPage(lv)
      }
      const folder = this.state.folderId ? findFolder(view.items, this.state.folderId) : null
      const items = (folder ? folder.children : view.items) ?? []
      // Next to a player, tasks and switches are its buttons.
      const player = items.find((it) => it.kind === 'player')
      const extras = player ? items.filter((it) => it.kind === 'task' || it.kind === 'switch') : []
      this.header(folder ? folder.label : view.name, '', {
        logo: (folder && icon(folder.icon)) || 'logo.png',
        mode: player ? 'compact' : folder ? 'title' : 'logo',
      })
      if (player) this.drawPlayer(player, extras)
      for (const it of items) if (it !== player && !extras.includes(it)) this.drawItem(it)
      // Room to scroll the last tile clear of the round screen's bottom,
      // only when it doesn't fit anyway.
      if (this.state.y - GAP > 450) this.add(widget.FILL_RECT, { x: 0, y: px(this.state.y), w: px(W), h: px(120), color: C.bg })
      this.startPolling()
    },

    drawItem(it) {
      if (it.kind === 'folder') {
        this.row(it, C.tile, () => push({ url: 'page/index.page', params: JSON.stringify({ folder: it.id }) }), 'chevron')
      } else if (it.kind === 'task') {
        const t = this.row(it, C.tile, this.confirming(it, () => t, C.tile))
      } else if (it.kind === 'switch') {
        const t = this.row(it, C.tile, () => this.run(it, 'toggle'), '')
        this.state.tiles[it.id] = {
          kind: it.kind,
          update: (s) => {
            if (s.status !== 'ok') return t.setRight('·')
            const on = s.state === 'on'
            t.setColor(on ? C.on : C.tile)
            t.setRight(on ? 'On' : 'Off', on ? C.onText : C.dim)
            if (it.icon === 'icon_heart') t.setIcon(on ? 'icons/icon_heart_on.png' : 'icons/icon_heart.png')
          },
        }
      } else if (it.kind === 'level') {
        const t = this.row(it, C.tile, () => push({ url: 'page/index.page', params: JSON.stringify({ level: it.id }) }), '')
        this.state.tiles[it.id] = {
          kind: it.kind,
          update: (s) => t.setRight(s.status === 'ok' ? `${s.level}${s.unit ?? ''}` : '·'),
        }
      } else if (it.kind === 'player') {
        this.drawPlayer(it, [])
      }
    },

    // A task that asks first (it.confirm, e.g. Skip & drop): the first tap
    // turns the button red and asks; a second tap within CONFIRM_MS runs it.
    confirming(it, ui, color) {
      let armed = 0
      return () => {
        if (!it.confirm || Date.now() - armed < CONFIRM_MS) {
          armed = 0
          ui().setColor(color)
          return this.run(it, 'run')
        }
        armed = Date.now()
        ui().setColor(C.danger)
        showToast({ content: `Tap again to ${(it.confirm.yes || 'confirm').toLowerCase()}` })
        setTimeout(() => {
          if (armed && Date.now() - armed >= CONFIRM_MS) {
            armed = 0
            ui().setColor(color)
          }
        }, CONFIRM_MS + 50)
      }
    },

    // A level's own page: its value on the left, a tall slider in the
    // middle (the round screen is tallest there; vertical, so it doesn't
    // fight the swipe that goes back), - and + on the right. Dragging moves
    // it here at once; letting go sends the value ("set").
    drawLevelPage(it) {
      this.header(it.label, '', { logo: icon(it.icon) || 'logo.png' })
      try {
        setScrollLock({ lock: true })
      } catch {}
      const top = this.state.y
      const sx = 185
      const sw = 110
      const sy = top
      const sh = 400 - top
      let lo = 0
      let hi = 100
      let unit = '%'
      let level = null
      this.state.dragging = false
      this.state.holdUntil = 0

      const value = this.text(sy + sh / 2 - 40, 80, '–', { x: 40, w: 140, size: 52 })
      const track = this.rect(sx, sy, sw, sh, C.track, 36)
      const fill = this.add(widget.FILL_RECT, { x: px(sx), y: px(sy + sh), w: px(sw), h: px(1), radius: px(36), color: C.accent })
      const show = (v) => {
        const f = Math.min(1, Math.max(0, (v - lo) / (hi - lo || 1)))
        const fh = Math.max(1, Math.round(sh * f))
        fill.setProperty(prop.MORE, { x: px(sx), y: px(sy + sh - fh), w: px(sw), h: px(fh), radius: px(Math.min(36, fh / 2)), color: C.accent })
        value.setProperty(prop.TEXT, `${Math.round(v)}${unit}`)
      }
      const at = (info) => lo + (hi - lo) * Math.min(1, Math.max(0, (sy + sh - (info?.y ?? 0)) / sh))
      const down = (info) => {
        if (!this.awake()) return
        this.state.dragging = true
        show(at(info))
      }
      const move = (info) => this.state.dragging && show(at(info))
      const up = (info) => {
        if (!this.state.dragging) return
        this.state.dragging = false
        const v = Math.round(at(info))
        level = v
        show(v)
        // Polls would show the old value until the lights catch up.
        this.state.holdUntil = Date.now() + 3000
        this.run(it, 'set', v)
      }
      for (const w of [track.r, fill]) {
        w.addEventListener(event.CLICK_DOWN, down)
        w.addEventListener(event.MOVE, move)
        w.addEventListener(event.CLICK_UP, up)
      }

      const bx = 312
      const bw = 104
      const bh = 96
      const mid = sy + sh / 2
      const plus = this.button(bx, mid - bh - 8, bw, bh, C.tile, () => this.run(it, 'up_20'))
      plus.on(this.text(mid - bh - 8, bh, '+', { x: bx, w: bw, size: 48 }))
      const minus = this.button(bx, mid + 8, bw, bh, C.tile, () => this.run(it, 'down_20'))
      minus.on(this.text(mid + 8, bh, '–', { x: bx, w: bw, size: 48 }))

      this.state.tiles[it.id] = {
        kind: it.kind,
        update: (s) => {
          if (this.state.dragging || Date.now() < this.state.holdUntil) return
          if (s.status !== 'ok' || typeof s.level !== 'number') return level === null && value.setProperty(prop.TEXT, '–')
          lo = s.min ?? lo
          hi = s.max ?? hi
          unit = s.unit ?? unit
          level = s.level
          show(level)
        },
      }
      this.state.y = 400
      this.startPolling()
    },

    // Now playing: a card with the song (up to two lines) and the artist,
    // the transport row, then `extras` as one row of icon buttons.
    drawPlayer(it, extras) {
      // Sized for one round screen under a compact header: each row is as
      // wide as the circle allows where it sits (span).
      let y = this.state.y
      this.state.keepsAwake = true
      const { x: cx, w: cw } = span(y, 112, 26)
      this.rect(cx, y, cw, 112, C.card, 26)
      // Boxes half again as tall as the font: the watch draws nothing when
      // a line doesn't fit its box.
      const song = this.ticker(y + 2, 58, { x: cx + 18, w: cw - 36, size: 38 })
      const by = this.ticker(y + 60, 48, { x: cx + 18, w: cw - 36, size: 30, color: C.dim })
      song.set('Nothing playing')
      // Play time: a thin line along the card's bottom, inside its corners.
      // Between polls it moves on by the watch's clock while playing.
      const lx = cx + 14
      const lw = cw - 28
      const ly = y + 112 - 7
      this.rect(lx, ly, lw, 3, C.track, 1)
      const fill = this.rect(lx, ly, 1, 3, C.track, 1)
      const pg = { p: 0, d: 0, at: 0, playing: false }
      this.state.progress = {
        step: () => {
          if (!pg.d) return fill.set(C.track, 1)
          const now = pg.p + (pg.playing ? Date.now() - pg.at : 0)
          fill.set(C.spotify, Math.max(1, Math.round(lw * Math.min(1, now / pg.d))))
        },
      }
      this.startTickers()
      y += 112 + 8

      const h = 78
      const { x: rx, w: rw } = span(y, h, R)
      const pw = 150
      const sw = Math.floor((rw - pw - 2 * GAP) / 2)
      const prev = this.button(rx, y, sw, h, C.tile, () => this.run(it, 'prev'))
      prev.on(this.img('icons/ui_prev.png', rx, y, sw, h, 44).im)
      const px0 = rx + sw + GAP
      const play = this.button(px0, y, pw, h, C.accent, () => this.run(it, 'toggle'), { press: C.accentPress })
      const playIcon = this.img('icons/ui_play_dark.png', px0, y, pw, h, 52)
      play.on(playIcon.im)
      const nx = rx + rw - sw
      const next = this.button(nx, y, sw, h, C.tile, () => this.run(it, 'next'))
      next.on(this.img('icons/ui_next.png', nx, y, sw, h, 44).im)
      y += h + 8

      const n = extras.length
      if (n) {
        const eh = 70
        const { x: ex, w: ew0 } = span(y, eh, R)
        const ew = Math.floor((ew0 - (n - 1) * GAP) / n)
        extras.forEach((e, i) => this.drawExtra(e, ex + i * (ew + GAP), y, ew, eh))
        y += eh + 10
      }

      // Audio Control: one round button, where the circle narrows.
      const as = 64
      const ax = (W - as) / 2
      const ab = this.button(ax, y, as, as, C.tile, () => this.openAudio(), { radius: as / 2 })
      ab.on(this.img('icons/icon_volume.png', ax, y, as, as, 48).im)
      y += as + GAP

      this.state.y = y

      this.state.tiles[it.id] = {
        kind: it.kind,
        update: (s) => {
          const ok = s.status === 'ok' && s.active
          const known = ok && typeof s.duration === 'number' && s.duration > 0
          Object.assign(pg, { p: known ? s.progress || 0 : 0, d: known ? s.duration : 0, at: Date.now(), playing: Boolean(ok && s.playing) })
          this.state.progress?.step()
          if (!ok) {
            song.set(s.message || 'Nothing playing')
            by.set('')
            return
          }
          song.set(s.song || '–')
          by.set(s.by || '')
          playIcon.set(s.playing ? 'icons/ui_pause_dark.png' : 'icons/ui_play_dark.png')
        },
      }
    },

    // Opens the watch's Audio Control. Notes where to come back to
    // (localStorage `returnTo`): opening nodrige again soon after reopens
    // this page (returnFromAudio).
    openAudio() {
      try {
        localStorage.setItem('returnTo', JSON.stringify({ folder: this.state.folderId, until: Date.now() + RETURN_MS }))
      } catch {}
      try {
        launchApp({ appId: AUDIO_CONTROL_APP, native: true })
      } catch {
        showToast({ content: "Couldn't open Audio Control" })
      }
    },

    // On the home page: back from Audio Control soon after, open the folder
    // we left.
    returnFromAudio() {
      let r = null
      try {
        r = JSON.parse(localStorage.getItem('returnTo', '') || 'null')
        localStorage.setItem('returnTo', '')
      } catch {}
      if (r && r.until > Date.now() && r.folder) push({ url: 'page/index.page', params: JSON.stringify({ folder: r.folder }) })
    },

    // One of the player's buttons: the icon alone; a task that asks to
    // confirm gets a trash icon and its short word ("Drop").
    drawExtra(it, x, y, w, h) {
      if (it.kind === 'switch') {
        const b = this.button(x, y, w, h, C.tile, () => this.run(it, 'toggle'))
        const src = icon(it.icon)
        const ic = src ? this.img(src, x, y, w, h, 48) : null
        const label = src ? null : this.text(y, h, it.label, { x, w, size: 26 })
        b.on(ic?.im ?? label)
        this.state.tiles[it.id] = {
          kind: it.kind,
          update: (s) => {
            if (s.status !== 'ok') return
            const on = s.state === 'on'
            if (it.icon === 'icon_heart') ic?.set(on ? 'icons/icon_heart_on.png' : 'icons/icon_heart.png')
            else b.setColor(on ? C.on : C.tile)
          },
        }
        return
      }
      const word = it.confirm?.yes || (icon(it.icon) ? '' : it.label)
      const src = it.confirm ? 'icons/ui_trash.png' : icon(it.icon)
      const b = this.button(x, y, w, h, C.tile, this.confirming(it, () => b, C.tile))
      const ws = []
      if (src && word) {
        // Icon and word side by side, centred together.
        const tw = Math.min(w - 64, word.length * 17 + 8)
        const x0 = x + (w - (40 + 10 + tw)) / 2
        ws.push(this.img(src, x0, y, 40, h, 40).im, this.text(y, h, word, { x: x0 + 50, w: tw, size: 28, left: true }))
      } else if (src) ws.push(this.img(src, x, y, w, h, 48).im)
      else ws.push(this.text(y, h, word, { x, w, size: 28 }))
      b.on(...ws)
    },

    // --- Talking to the Core (through the phone) -------------------------------

    run(it, op, value) {
      const g = getApp()._options.globalData
      if (g.busy) return
      g.busy = true
      this.status('…')
      this.holdScreen('run', AWAKE_CAP_MS)
      this.request({ method: 'nodrige.run', params: { item: it.id, op, ...(value !== undefined && { value }) } }, { timeout: 16000 })
        .then((r) => {
          if (r?.error) return showToast({ content: r.error })
          this.state.holdUntil = 0 // the Core's answer beats the slider's hold
          this.state.tiles[it.id]?.update(r)
          if (r.status !== 'ok' || it.kind === 'task') showToast({ content: r.message || (r.status === 'ok' ? 'Done' : 'Failed') })
        })
        .catch(() => showToast({ content: 'No answer from the phone' }))
        .finally(() => {
          g.busy = false
          this.status('')
          this.holdScreen('run', AFTER_RUN_MS)
        })
    },

    status(s) {
      try {
        const t = this.state.title
        if (t === null || t === undefined) return this.state.status?.setProperty(prop.TEXT, s)
        // A titled page shows it in the title's place.
        this.state.status?.setProperty(prop.TEXT, !s ? t : s === '…' ? `${t} …` : s)
        this.state.status?.setProperty(prop.COLOR, s && s !== '…' ? C.dim : C.text)
      } catch {}
    },

    poll() {
      const g = getApp()._options.globalData
      const top = g.pageStack?.[g.pageStack.length - 1] === this.state.token
      const ids = Object.keys(this.state.tiles).filter((id) => READABLE[this.state.tiles[id].kind])
      if (!top || !ids.length || g.busy || this.state.polling) return
      this.state.polling = true
      this.request({ method: 'nodrige.state', params: { items: ids } }, { timeout: 9000 })
        .then((r) => {
          if (r?.error) return this.status(r.error)
          this.status('')
          for (const id of ids) if (r.states?.[id]) this.state.tiles[id]?.update(r.states[id])
          // The config changed (or another was picked) in the console.
          if (r.tag && g.view && r.tag !== g.view.tag) this.status('Menu changed: reopen')
        })
        .catch(() => this.status('No answer from the phone'))
        .finally(() => {
          this.state.polling = false
        })
    },

    startPolling() {
      this.stopPolling()
      if (!Object.values(this.state.tiles).some((t) => READABLE[t.kind])) return
      this.poll()
      this.state.timer = setInterval(() => this.poll(), POLL_MS)
    },

    stopPolling() {
      if (this.state.timer) clearInterval(this.state.timer)
      this.state.timer = null
    },
  }),
)
