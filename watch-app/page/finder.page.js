// TEMPORARY test page: finds app IDs this watch lets an app open, to find
// the watch's "Audio Control" app, which isn't among Zepp OS's documented
// system apps (the SYSTEM_APP_* constants). Opened from the last row of the
// home page ("Find Audio Control"). Remove it (and that row) once found.
//
// It lists, as rows to tap:
//   1. IDs near the documented ones that checkSystemApp accepts but no
//      constant names: the likely candidates. Tap one to open it natively.
//   2. Mini-programs found by getPackageInfoById in that range (name shown).
//   3. The documented system apps, for reference (name = value).
// Each row shows the ID: tell Claude which one opens Audio Control.
import { createWidget, widget, align, text_style, event } from '@zos/ui'
import * as router from '@zos/router'
import { showToast } from '@zos/interaction'
import { px } from '@zos/utils'
// API 4.0 (the T-Rex 3 has it); undefined elsewhere.
import { getPackageInfoById as pkgById } from '@zos/app'

const W = 480
const X = 50
const TW = 380
const C = { tile: 0x1a2028, hit: 0x0f3d33, ref: 0x10151b, text: 0xffffff, dim: 0x8592a3, accent: 0x2dd4bf }
const MARGIN = 40 // how far past the documented IDs to look
const MAX_IDS = 600

function known() {
  const out = []
  for (const k of Object.keys(router)) {
    if (k.startsWith('SYSTEM_APP_') && typeof router[k] === 'number') out.push({ name: k.slice(11), id: router[k] })
  }
  return out.sort((a, b) => a.id - b.id)
}

// checkSystemApp is documented as returning nothing: keep whatever it gives.
function check(id) {
  try {
    return { ok: true, value: router.checkSystemApp({ appId: id }) }
  } catch (e) {
    return { ok: false, value: String(e?.message ?? e) }
  }
}

function pkgName(id) {
  if (typeof pkgById !== 'function') return null
  try {
    const p = pkgById({ appId: id })
    if (!p || typeof p !== 'object') return null
    return p.appName || p.name || p.app?.appName || JSON.stringify(p).slice(0, 40)
  } catch {
    return null
  }
}

// The IDs to try: around each documented one (they may be spread out), and
// the whole span when they're close together.
function candidates(ks) {
  const ids = new Set()
  if (!ks.length) return []
  const lo = ks[0].id
  const hi = ks[ks.length - 1].id
  if (hi - lo <= MAX_IDS - 2 * MARGIN) for (let i = Math.max(0, lo - MARGIN); i <= hi + MARGIN; i++) ids.add(i)
  else for (const k of ks) for (let i = Math.max(0, k.id - 10); i <= k.id + 10; i++) ids.add(i)
  return [...ids].sort((a, b) => a - b).slice(0, MAX_IDS)
}

Page({
  build() {
    let y = 30
    const text = (s, { size = 24, color = C.text, h = 36 } = {}) => {
      createWidget(widget.TEXT, {
        x: px(X), y: px(y), w: px(TW), h: px(h), text: s, text_size: px(size), color,
        align_h: align.CENTER_H, align_v: align.CENTER_V, text_style: text_style.WRAP,
      })
      y += h
    }
    const row = (label, sub, color, onTap) => {
      const h = sub ? 84 : 64
      const r = createWidget(widget.FILL_RECT, { x: px(X), y: px(y), w: px(TW), h: px(h), radius: px(22), color })
      const t = createWidget(widget.TEXT, {
        x: px(X + 16), y: px(y), w: px(TW - 32), h: px(sub ? 48 : h), text: label, text_size: px(28), color: C.text,
        align_h: align.CENTER_H, align_v: align.CENTER_V, text_style: text_style.ELLIPSIS,
      })
      const ws = [r, t]
      if (sub) {
        ws.push(createWidget(widget.TEXT, {
          x: px(X + 16), y: px(y + 44), w: px(TW - 32), h: px(32), text: sub, text_size: px(20), color: C.dim,
          align_h: align.CENTER_H, align_v: align.CENTER_V, text_style: text_style.ELLIPSIS,
        }))
      }
      if (onTap) ws.forEach((w) => w.addEventListener(event.CLICK_UP, onTap))
      y += h + 10
    }
    const open = (id, native = true) => () => {
      showToast({ content: `Opening ${id}…` })
      try {
        router.launchApp(native ? { appId: id, native: true } : { appId: id })
      } catch (e) {
        showToast({ content: `${id}: ${e?.message ?? e}` })
      }
    }

    text('Find Audio Control', { size: 30, h: 44 })
    const ks = known()
    if (!ks.length) {
      text('This watch exposes no SYSTEM_APP constants.', { size: 22, color: C.dim, h: 60 })
      y += 140
      return
    }
    const names = new Map(ks.map((k) => [k.id, k.name]))
    const ids = candidates(ks)
    const answers = new Map(ids.map((id) => [id, check(id)]))
    // What checkSystemApp says for a documented app = what "can open" looks like.
    const yes = answers.get(ks.find((k) => answers.has(k.id))?.id)?.value
    const says = (id) => {
      const a = answers.get(id)
      return a?.ok && a.value !== undefined && JSON.stringify(a.value) === JSON.stringify(yes)
    }
    const informative = yes !== undefined
    text(
      informative
        ? `IDs ${ids[0]}–${ids[ids.length - 1]}. Green: can open, no name. Tap to try.`
        : `checkSystemApp tells nothing here. Unnamed IDs ${ids[0]}–${ids[ids.length - 1]}: tap to try.`,
      { size: 20, color: C.dim, h: 56 },
    )

    // 1. The candidates.
    let n = 0
    for (const id of ids) {
      if (names.has(id)) continue
      if (informative && !says(id)) continue
      if (++n > 120) break
      row(`ID ${id}`, informative ? `checkSystemApp: ${JSON.stringify(answers.get(id).value)}` : null, informative ? C.hit : C.tile, open(id))
    }
    if (!n) text('No unnamed ID here can be opened.', { size: 22, color: C.dim, h: 40 })

    // 2. Mini-programs with these IDs.
    const pkgs = ids.map((id) => ({ id, name: pkgName(id) })).filter((p) => p.name)
    if (pkgs.length) {
      text('Mini-programs', { size: 24, color: C.accent, h: 44 })
      for (const p of pkgs) row(`${p.name}`, `mini-program ${p.id}`, C.tile, open(p.id, false))
    }

    // 3. The documented ones, for reference.
    text(`Documented (${ks.length})`, { size: 24, color: C.accent, h: 44 })
    for (const k of ks) row(`${k.name} = ${k.id}`, null, C.ref, open(k.id))
    y += 120
    createWidget(widget.FILL_RECT, { x: 0, y: px(y), w: px(W), h: px(1), color: 0x000000 })
  },
})
