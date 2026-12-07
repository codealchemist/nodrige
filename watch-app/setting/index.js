// Settings page, shown in the Zepp phone app (Device > T-Rex 3 > the app
// list > nodrige). Two steps: the Core's address (prefilled at build), then
// pairing with the 6-digit code the nodrige console shows under Watches.
// The companion service (app-side) does the pairing and the connection test
// and answers in pairResult / testResult, which re-renders this page.
//
// The buttons that take text (Edit, Pair) are TextInputs: the only control
// that opens the phone's text editor. Text settings are stored as JSON
// strings, so a code like "012345" keeps its leading zero.
import DEFAULTS from '../app-side/defaults.local.js'

const BLUE = '#2d7ff9'
const GREY = '#8a8f98'
const RED = '#d9534f'
const GREEN = '#2e9d5b'
const INK = '#1d1f23'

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
        background: 'white',
        borderRadius: '14px',
        padding: '4px 16px 12px',
        marginBottom: '16px',
        boxShadow: '0 1px 3px rgba(0,0,0,0.08)',
      },
    },
    [title && text(title, { fontSize: '13px', fontWeight: '600', color: GREY, textTransform: 'uppercase', letterSpacing: '0.5px', padding: '12px 0 4px' }), ...children],
  )
}

// A pill-shaped button. With onChange it opens the text editor.
function pill(label, { onChange, onClick, primary = true, value = '', wide = false }) {
  const style = {
    borderRadius: '20px',
    background: primary ? BLUE : '#eef3fb',
    color: primary ? 'white' : BLUE,
    fontSize: '15px',
    fontWeight: '600',
    lineHeight: '38px',
    padding: '0 18px',
    textAlign: 'center',
    ...(wide && { width: '100%', boxSizing: 'border-box' }),
  }
  if (onClick) return Button({ label, style, onClick })
  return View({ style }, [TextInput({ label, value, onChange })])
}

function result(r, pendingText) {
  if (!r) return null
  return text(r.pending ? pendingText : `${r.ok ? '✓' : '✕'} ${r.message}`, {
    fontSize: '13px',
    lineHeight: '18px',
    marginTop: '10px',
    color: r.pending ? GREY : r.ok ? GREEN : RED,
  })
}

AppSettingsPage({
  build(props) {
    const storage = props.settingsStorage
    const coreUrl = read(storage, 'coreUrl') || DEFAULTS.coreUrl || ''
    const token = read(storage, 'token')
    const watchName = read(storage, 'watchName')
    const pairResult = read(storage, 'pairResult') || null
    const testResult = read(storage, 'testResult') || null
    const paired = Boolean(token)

    const status = card('', [
      View({ style: { padding: '12px 0 0' } }, [
        text('nodrige', { fontSize: '22px', fontWeight: '700', color: INK }),
        text(paired ? `● Paired as "${watchName || 'this watch'}"` : '● Not paired yet', {
          fontSize: '15px',
          marginTop: '6px',
          color: paired ? GREEN : RED,
        }),
        text(
          paired
            ? 'Open nodrige on the watch. Its menu and name are set in the nodrige console, under Watches.'
            : 'The watch reaches your nodrige Core through this phone, so the phone must be on the home Wi-Fi.',
          { fontSize: '13px', color: GREY, marginTop: '6px', lineHeight: '18px' },
        ),
      ]),
    ])

    const address = card('1 · Core address', [
      View({ style: { display: 'flex', flexDirection: 'row', alignItems: 'center', paddingTop: '6px' } }, [
        View({ style: { flex: 1, minWidth: 0, paddingRight: '12px' } }, [
          text(coreUrl || 'Not set', { fontSize: '15px', color: coreUrl ? INK : RED, wordBreak: 'break-all' }),
          text(read(storage, 'coreUrl') ? 'Set here' : 'Prefilled', { fontSize: '12px', color: GREY, marginTop: '2px' }),
        ]),
        pill(coreUrl ? 'Edit' : 'Add', {
          primary: !coreUrl,
          value: coreUrl,
          onChange: (v) => storage.setItem('coreUrl', JSON.stringify(String(v ?? '').trim())),
        }),
      ]),
    ])

    const pairSteps = [
      text('In the nodrige console, open Watches and add this watch (or tap "Pair again" on it). Then tap Pair here and type the 6-digit code it shows.', {
        fontSize: '14px',
        color: INK,
        lineHeight: '20px',
        padding: '6px 0 12px',
      }),
      pill(paired ? 'Pair again with a new code' : 'Pair', {
        primary: !paired,
        wide: true,
        onChange: (v) => {
          storage.setItem('pairResult', JSON.stringify({ pending: true }))
          storage.setItem('pairCode', JSON.stringify(String(v ?? '').trim()))
        },
      }),
      result(pairResult, 'Pairing… (if this stays, open nodrige on the watch once)'),
    ]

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
                storage.removeItem('testResult')
              },
            }),
          ]),
        ])
      : null

    return View({ style: { padding: '16px', background: '#f4f5f7', minHeight: '100vh' } }, [status, address, pair, test].filter(Boolean))
  },
})
