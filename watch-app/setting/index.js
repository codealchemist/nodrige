// Settings page, shown in the Zepp phone app (Device > T-Rex 3 > the app
// list > nodrige). Two steps: the Core's address (prefilled at build), then
// pairing: tap Add a watch in the nodrige console (Watches), which makes the
// Core listen for one request, tap Pair here, and approve the request there;
// the console shows the same 4-digit number as this page.
// The companion service (app-side) does the pairing and the connection test
// and answers in pairState / pairResult / testResult, which re-render this page.
//
// Edit is a TextInput: the only control that opens the phone's text editor.
// Text settings are stored as JSON strings.
import DEFAULTS from '../app-side/defaults.local.js'

// Dark, in the nodrige console's colours (web-console/src/styles.css).
const C = {
  bg: '#0a0d11',
  panel: '#11161c',
  panel2: '#171d25',
  line: '#222a35',
  text: '#e8edf3',
  muted: '#8592a3',
  accent: '#2dd4bf',
  accentInk: '#03161a',
  grad: 'linear-gradient(135deg, #22d3ee 0%, #34d399 100%)',
  ok: '#34d399',
  err: '#f87171',
}

function read(storage, key) {
  const v = storage.getItem(key)
  if (v === undefined || v === null || v === '') return ''
  try {
    const parsed = JSON.parse(v)
    return parsed
  } catch {
    return String(v)
  }
}

const text = (s, style = {}) => Text({ style: { display: 'block', ...style } }, s)

function card(title, children) {
  return View(
    {
      style: {
        background: C.panel,
        border: `1px solid ${C.line}`,
        borderRadius: '14px',
        padding: '4px 16px 12px',
        marginBottom: '16px',
      },
    },
    [title && text(title, { fontSize: '13px', fontWeight: '600', color: C.muted, textTransform: 'uppercase', letterSpacing: '0.5px', padding: '12px 0 4px' }), ...children],
  )
}

// A pill-shaped button. With onChange it opens the text editor.
function pill(label, { onChange, onClick, primary = true, value = '', wide = false, small = false, placeholder, maxLength }) {
  const style = {
    borderRadius: '20px',
    flexShrink: 0,
    whiteSpace: 'nowrap',
    background: primary ? C.grad : C.panel2,
    border: primary ? 'none' : `1px solid ${C.line}`,
    color: primary ? C.accentInk : C.accent,
    fontSize: small ? '13px' : '15px',
    fontWeight: '600',
    lineHeight: small ? '30px' : '38px',
    padding: small ? '0 12px' : '0 18px',
    textAlign: 'center',
    ...(wide && { width: '100%', boxSizing: 'border-box' }),
  }
  if (onClick) return Button({ label, style, onClick })
  return View({ style }, [TextInput({ label, value, onChange, ...(placeholder && { placeholder }), ...(maxLength && { maxLength }) })])
}

function result(r, pendingText) {
  if (!r) return null
  return text(r.pending ? pendingText : `${r.ok ? '✓' : '✕'} ${r.message}`, {
    fontSize: '13px',
    lineHeight: '18px',
    marginTop: '10px',
    color: r.pending ? C.muted : r.ok ? C.ok : C.err,
  })
}

AppSettingsPage({
  build(props) {
    const storage = props.settingsStorage
    const coreUrl = read(storage, 'coreUrl') || DEFAULTS.coreUrl || ''
    const token = read(storage, 'token')
    const watchName = read(storage, 'watchName')
    const pairResult = read(storage, 'pairResult') || null
    const pairState = read(storage, 'pairState') || null
    const testResult = read(storage, 'testResult') || null
    const paired = Boolean(token)

    const status = card('', [
      View({ style: { padding: '12px 0 0' } }, [
        text('nodrige', { fontSize: '22px', fontWeight: '700', color: C.text }),
        text(paired ? `● Paired as "${watchName || 'this watch'}"` : '● Not paired yet', {
          fontSize: '15px',
          marginTop: '6px',
          color: paired ? C.ok : C.err,
        }),
        text(
          paired
            ? 'Open nodrige on the watch. Its menu and name are set in the nodrige console, under Watches.'
            : 'The watch reaches your nodrige Core through this phone, so the phone must be on the home Wi-Fi.',
          { fontSize: '13px', color: C.muted, marginTop: '6px', lineHeight: '18px' },
        ),
      ]),
    ])

    const address = card('1 · Core address', [
      // One line: the address shortens with "…" rather than wrapping.
      View({ style: { display: 'flex', flexDirection: 'row', alignItems: 'center', paddingTop: '6px', gap: '10px' } }, [
        View({ style: { flex: 1, minWidth: 0, overflow: 'hidden' } }, [
          text(coreUrl || 'Not set', {
            fontSize: '15px',
            color: coreUrl ? C.text : C.err,
            whiteSpace: 'nowrap',
            overflow: 'hidden',
            textOverflow: 'ellipsis',
          }),
          text(read(storage, 'coreUrl') ? 'Set here' : 'Prefilled', { fontSize: '12px', color: C.muted, marginTop: '2px' }),
        ]),
        pill(coreUrl ? 'Edit' : 'Add', {
          primary: !coreUrl,
          small: true,
          value: coreUrl,
          placeholder: 'http://192.168.0.133:7080',
          onChange: (v) => storage.setItem('coreUrl', JSON.stringify(String(v ?? '').trim())),
        }),
      ]),
    ])

    // Pairing: Pair asks the Core; the console (Watches) approves it. While
    // it waits, this shows the number the console shows too.
    const waiting = pairState?.status === 'waiting'
    const ask = () => {
      storage.removeItem('pairResult')
      storage.setItem('pairState', JSON.stringify({ status: 'starting' }))
      storage.setItem('pairRequest', String(Date.now()))
    }
    const pairSteps = waiting
      ? [
          text('Approve it in the nodrige console, under Watches. It shows this number too:', {
            fontSize: '14px',
            color: C.text,
            lineHeight: '20px',
            padding: '6px 0 10px',
          }),
          text(pairState.check, {
            fontSize: '44px',
            fontWeight: '700',
            letterSpacing: '8px',
            textAlign: 'center',
            color: C.text,
            background: C.panel2,
            border: `1px solid ${C.accent}`,
            borderRadius: '12px',
            padding: '10px 0',
            marginBottom: '12px',
          }),
          text('Waiting for approval…', { fontSize: '13px', color: C.muted, textAlign: 'center', marginBottom: '12px' }),
          View({ style: { display: 'flex', flexDirection: 'row', gap: '10px' } }, [
            View({ style: { flex: 1 } }, [
              pill('Check now', { primary: false, wide: true, onClick: () => storage.setItem('pairCheck', String(Date.now())) }),
            ]),
            View({ style: { flex: 1 } }, [
              pill('Cancel', { primary: false, wide: true, onClick: () => storage.setItem('pairCancel', String(Date.now())) }),
            ]),
          ]),
        ]
      : [
          text(
            paired
              ? 'To pair again: in the nodrige console, open Watches and tap Add a watch. Then tap Pair again here and approve it there (pick "Re-pair").'
              : 'In the nodrige console, open Watches and tap Add a watch. Then tap Pair here and approve the request there.',
            { fontSize: '14px', color: C.text, lineHeight: '20px', padding: '6px 0 12px' },
          ),
          pairState?.status === 'starting'
            ? text('Asking the Core…', { fontSize: '14px', color: C.muted, textAlign: 'center', padding: '8px 0' })
            : pill(paired ? 'Pair again' : 'Pair', { primary: !paired, wide: true, onClick: ask }),
        ]
    pairSteps.push(result(pairResult, ''))

    const pair = card(paired ? '2 · Pairing' : '2 · Pair this watch', pairSteps)

    const test = paired
      ? card('Check', [
          View({ style: { paddingTop: '6px' } }, [
            pill('Test connection', {
              primary: false,
              wide: true,
              onClick: () => {
                storage.setItem('testResult', JSON.stringify({ pending: true }))
                storage.setItem('testRequest', String(Date.now()))
              },
            }),
          ]),
          result(testResult, 'Testing… (if this stays, open nodrige on the watch once)'),
          View({ style: { paddingTop: '12px' } }, [
            pill('Unpair', {
              primary: false,
              wide: true,
              onClick: () => {
                storage.removeItem('token')
                storage.removeItem('watchName')
                storage.removeItem('pairResult')
                storage.removeItem('pairState')
                storage.removeItem('testResult')
              },
            }),
          ]),
        ])
      : null

    return View({ style: { padding: '16px', background: C.bg, color: C.text, minHeight: '100vh' } }, [status, address, pair, test].filter(Boolean))
  },
})
