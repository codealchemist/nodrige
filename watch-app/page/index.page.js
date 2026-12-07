// The one page: a config's menu (or one folder of it) as a list of tiles.
// The home page fetches the menu from the Core; a folder opens this same page
// again with the folder's id, and the watch's Back button returns.
//
// Tiles by kind (WatchItem.kind, see core-server-poc/src/watch):
//   task    tap runs it
//   switch  tap toggles; green when on
//   level   -  value  +   (a fifth of the range per tap)
//   player  song, then << > || >>
//   folder  tap opens it
//
// While a page is on top it reads its switches, levels and players every
// POLL_MS, and stops as soon as it's left or closed: the app costs nothing
// when it isn't on screen.
import { BasePage } from '@zeppos/zml/base-page'
import { createWidget, deleteWidget, widget, prop, align, text_style, event } from '@zos/ui'
import { push } from '@zos/router'
import { showToast } from '@zos/interaction'
import { px } from '@zos/utils'

const POLL_MS = 4000
const W = 480
const TILE_W = 360
const X = (W - TILE_W) / 2
const GAP = 12

const C = {
  bg: 0x000000,
  tile: 0x2a2f36,
  task: 0x1d4f91,
  on: 0x1f7a45,
  off: 0x2a2f36,
  dim: 0x8592a3,
  text: 0xffffff,
  error: 0xb3402e,
}
const READABLE = { switch: true, level: true, player: true }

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
      token: 0,
      tiles: {}, // item id -> { kind, update(state) }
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
      // Pages stack up as folders open: only the top one polls.
      const g = getApp()._options.globalData
      g.pageStack = g.pageStack ?? []
      this.state.token = Date.now() + Math.random()
      g.pageStack.push(this.state.token)
    },

    build() {
      const g = getApp()._options.globalData
      if (this.state.folderId && g.view) return this.draw(g.view)
      this.header('nodrige', 'Loading…')
      this.request({ method: 'nodrige.view', params: { have: g.view?.tag } }, { timeout: 10000 })
        .then((v) => {
          if (v?.error) return this.fail(v.error)
          if (!v?.unchanged) g.view = v
          this.draw(g.view)
        })
        .catch((err) => this.fail(`No answer from the phone (${err?.message ?? err})`))
    },

    onDestroy() {
      this.stopPolling()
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
      this.state.widgets = []
      this.state.tiles = {}
      this.state.y = 0
    },

    add(type, opts) {
      const w = createWidget(type, opts)
      this.state.widgets.push(w)
      return w
    },

    text(y, h, s, { size = 28, color = C.text, x = X, w = TILE_W, wrap = false } = {}) {
      return this.add(widget.TEXT, {
        x: px(x), y: px(y), w: px(w), h: px(h),
        text: s, text_size: px(size), color,
        align_h: align.CENTER_H, align_v: align.CENTER_V,
        text_style: wrap ? text_style.WRAP : text_style.ELLIPSIS,
      })
    },

    // A rounded tile with a centred label; tap calls onTap. Returns setters.
    tile(y, h, label, color, onTap, { x = X, w = TILE_W, size = 30 } = {}) {
      const rect = this.add(widget.FILL_RECT, { x: px(x), y: px(y), w: px(w), h: px(h), radius: px(24), color })
      const txt = this.text(y, h, label, { x: x + 16, w: w - 32, size })
      if (onTap) {
        rect.addEventListener(event.CLICK_UP, onTap)
        txt.addEventListener(event.CLICK_UP, onTap)
      }
      return {
        setColor: (c) => rect.setProperty(prop.MORE, { x: px(x), y: px(y), w: px(w), h: px(h), radius: px(24), color: c }),
        setText: (s) => txt.setProperty(prop.TEXT, s),
      }
    },

    header(title, sub) {
      this.clear()
      this.text(40, 44, title, { size: 32 })
      this.state.status = this.text(84, 34, sub ?? '', { size: 22, color: C.dim })
      this.state.y = 130
    },

    fail(message) {
      this.header('nodrige', '')
      this.text(150, 180, message, { size: 26, color: C.text, wrap: true })
      this.tile(350, 80, 'Retry', C.task, () => this.build())
    },

    draw(view) {
      const folder = this.state.folderId ? findFolder(view.items, this.state.folderId) : null
      const items = folder ? folder.children : view.items
      this.header(folder ? folder.label : view.name, '')
      for (const it of items ?? []) this.drawItem(it)
      // Room to scroll the last tile clear of the round screen's bottom.
      this.add(widget.FILL_RECT, { x: 0, y: px(this.state.y), w: px(W), h: px(120), color: C.bg })
      this.startPolling()
    },

    drawItem(it) {
      const y = this.state.y
      if (it.kind === 'folder') {
        this.tile(y, 90, `${it.label}  >`, C.tile, () => push({ url: 'page/index.page', params: JSON.stringify({ folder: it.id }) }))
        this.state.y += 90 + GAP
      } else if (it.kind === 'task') {
        this.tile(y, 90, it.label, C.task, () => this.run(it, 'run'))
        this.state.y += 90 + GAP
      } else if (it.kind === 'switch') {
        const t = this.tile(y, 90, it.label, C.off, () => this.run(it, 'toggle'))
        this.state.tiles[it.id] = {
          kind: it.kind,
          update: (s) => {
            if (s.status !== 'ok') return t.setText(`${it.label}  ·`)
            t.setColor(s.state === 'on' ? C.on : C.off)
            t.setText(`${it.label}  ${s.state === 'on' ? 'On' : 'Off'}`)
          },
        }
        this.state.y += 90 + GAP
      } else if (it.kind === 'level') {
        this.tile(y, 90, '-', C.tile, () => this.run(it, 'down_20'), { w: 86, size: 40 })
        this.tile(y, 90, '+', C.tile, () => this.run(it, 'up_20'), { x: X + TILE_W - 86, w: 86, size: 40 })
        const v = this.text(y, 90, it.label, { x: X + 90, w: TILE_W - 180, size: 26, wrap: true })
        this.state.tiles[it.id] = {
          kind: it.kind,
          update: (s) => v.setProperty(prop.TEXT, s.status === 'ok' ? `${it.label}\n${s.level}${s.unit ?? ''}` : it.label),
        }
        this.state.y += 90 + GAP
      } else if (it.kind === 'player') {
        const song = this.text(y, 70, it.label, { size: 24, color: C.dim, wrap: true })
        const bw = (TILE_W - 2 * GAP) / 3
        this.tile(y + 74, 80, '<<', C.tile, () => this.run(it, 'prev'), { w: bw, size: 34 })
        const play = this.tile(y + 74, 80, '>  ||', C.task, () => this.run(it, 'toggle'), { x: X + bw + GAP, w: bw, size: 34 })
        this.tile(y + 74, 80, '>>', C.tile, () => this.run(it, 'next'), { x: X + 2 * (bw + GAP), w: bw, size: 34 })
        this.state.tiles[it.id] = {
          kind: it.kind,
          update: (s) => {
            if (s.status !== 'ok' || !s.active) return song.setProperty(prop.TEXT, s.message || 'Nothing playing')
            song.setProperty(prop.TEXT, `${s.song}${s.by ? `\n${s.by}` : ''}`)
            play.setColor(s.playing ? C.on : C.task)
          },
        }
        this.state.y += 74 + 80 + GAP
      }
    },

    // --- Talking to the Core (through the phone) -------------------------------

    run(it, op) {
      const g = getApp()._options.globalData
      if (g.busy) return
      g.busy = true
      this.status('…')
      this.request({ method: 'nodrige.run', params: { item: it.id, op } }, { timeout: 16000 })
        .then((r) => {
          if (r?.error) return showToast({ content: r.error })
          this.state.tiles[it.id]?.update(r)
          if (r.status !== 'ok' || it.kind === 'task') showToast({ content: r.message || (r.status === 'ok' ? 'Done' : 'Failed') })
        })
        .catch(() => showToast({ content: 'No answer from the phone' }))
        .finally(() => {
          g.busy = false
          this.status('')
        })
    },

    status(s) {
      try {
        this.state.status?.setProperty(prop.TEXT, s)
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
