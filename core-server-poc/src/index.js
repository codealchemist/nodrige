import 'dotenv/config'
import { installCoreLog } from './console/coreLog.js'
import { loadIntegrationSettings } from './settings/integrations.js'
import { buildIntegrationsRouter } from './settings/routes.js'
import express from 'express'
import https from 'node:https'
import http from 'node:http'
import fs from 'node:fs'
import os from 'node:os'
import crypto from 'node:crypto'
import { caCertPath, ensureDevCert, lanAddresses } from './devCert.js'
import { createControllers, OPS, validateBindings, validateLabels } from './controllers/index.js'
import { createBluetooth } from './controllers/bluetooth.js'
import { requireAuth, tokenProblem } from './identity/verifyToken.js'
import { passkeyPublicRouter, passkeyRouter } from './identity/passkeys.js'
import { createMqttAdapter } from './connectivity/adapters/mqttAdapter.js'
import { answerDiscovery } from './connectivity/discovery.js'
import { wireBroker } from './connectivity/broker.js'
import { stateEngine } from './state/stateEngine.js'
import { loadExtension } from './extensions/loader.js'
import echoExtension from './extensions/echo/index.js'
import menuTasksExtension from './extensions/menu-tasks/index.js'
import weatherExtension from './extensions/weather/index.js'
import messagesExtension, { notifyPanels } from './extensions/messages/index.js'
import { startWifiWatch } from './messages/wifi.js'
import { buildMessagesRouter } from './messages/routes.js'
import spotifyExtension, { spotifyPublicRouter, spotifyRouter } from './extensions/spotify/index.js'
import { createProvisioningOrchestrator } from './provisioning/orchestrator.js'
import { bleWifiStrategy } from './provisioning/strategies/bleWifi.js'
import { bleGatewayStrategy } from './provisioning/strategies/bleGateway.js'
import { buildProvisioningRouter } from './provisioning/routes.js'
import { buildDeviceConfigRouter } from './devices/configRoutes.js'
import path from 'node:path'
import { createDeviceRegistry } from './devices/registry.js'
import { createConfigLibrary } from './configs/library.js'
import { buildConsoleRouter, iconRouter } from './console/routes.js'
import { attachMqttBridge } from './console/mqttBridge.js'
import { tuyaSceneNames } from './extensions/menu-tasks/tuya.js'
import { buildWatchAdminRouter, buildWatchRouter } from './watch/index.js'
import { createWatchRegistry } from './watch/registry.js'

// Keep the Core's log for the console's Logs page (still printed as before).
installCoreLog()
if (tokenProblem()) {
  console.error(`[core] ${tokenProblem()}: every API request will be refused. Set your own in .env, e.g. DEV_BEARER_TOKEN=$(openssl rand -hex 24)`)
}
for (const k of ['CORE_MQTT_PASSWORD', 'CONSOLE_MQTT_PASSWORD']) {
  if (!process.env[k]) console.error(`[core] ${k} is not set in .env: the broker will refuse that login`)
}

// Integration ids and secrets saved from the console override .env.
const savedSettings = loadIntegrationSettings()
if (savedSettings) console.log(`[core] ${savedSettings} integration setting(s) from the console`)

const app = express()
app.use(express.json())

// Dev-only CORS: web-provisioner runs on a different origin (a static file
// server, see web-provisioner/scripts/serve.mjs) than the Core's API, and
// browsers block cross-origin fetch without this. Scoped to POC use — a real
// deployment would restrict CORS_ORIGIN rather than defaulting to "*".
app.use((req, res, next) => {
  res.setHeader('Access-Control-Allow-Origin', process.env.CORS_ORIGIN || '*')
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization')
  res.setHeader('Access-Control-Allow-Methods', 'GET, POST, PUT, PATCH, DELETE, OPTIONS')
  if (req.method === 'OPTIONS') return res.sendStatus(204)
  next()
})

// Unauthenticated (ch.0 §0.7 acceptance checklist)
app.get('/health', (req, res) => res.json({ status: 'ok' }))
// The local CA that issued this Core's certificate (src/devCert.js), to
// trust once on each device. Public: it holds no key. The content type lets
// iOS Safari offer to install it as a profile.
app.get('/ca.crt', (req, res) => {
  res.type('application/x-x509-ca-cert')
  res.setHeader('Content-Disposition', 'attachment; filename="nodrige-ca.crt"')
  res.sendFile(caCertPath)
})
// The same CA's fingerprint, for the console's "set up this device" guide:
// compare it with one from a device that already trusts the CA (this page
// arrives over the very connection being checked, so it can't vouch alone).
app.get('/ca.json', (req, res) => {
  try {
    const ca = new crypto.X509Certificate(fs.readFileSync(caCertPath))
    res.json({ name: ca.subject.replace(/^CN=|\n.*$/gs, ''), sha256: ca.fingerprint256, validTo: new Date(ca.validTo).toISOString() })
  } catch (err) {
    res.status(500).json({ error: `Can't read the CA certificate: ${err.message}` })
  }
})

// Web console (nodrige/web-console): the built app and the icon artwork are
// public; its API calls below need the bearer token like everything else.
app.use('/console', express.static(path.resolve('../web-console/dist')))
app.get('/console/*', (req, res, next) =>
  req.path.startsWith('/console/session') ? next() : res.sendFile(path.resolve('../web-console/dist/index.html'), err => err && next()))
app.use(iconRouter())
app.use(spotifyPublicRouter())  // Spotify's sign-in redirect lands here
app.use(passkeyPublicRouter())  // signing in with a passkey, instead of the token

// /watch/* checks its own tokens (src/watch): a paired watch's token opens
// only those routes.
app.use((req, res, next) => (req.path.startsWith('/watch/') ? next() : requireAuth(req, res, next)))
app.use(passkeyRouter())        // adding and removing passkeys

// --- Connectivity & Command Broker (ch.5) ---
let broker
let deviceConfig
// Per-device settings the panel keeps, sent as commands when it comes online
// and when they change in the console (console/routes.js):
//   { action: "alias", value }       its name in the console ("" = none)
//   { action: "brightness", value }  screen brightness, 5-100 % (once set)
// (Dashboard mode is part of the config: its dashboard's "enabled".)
const sendCommand = (d, action, value) =>
  Promise.resolve()
    .then(() => broker.dispatchCommand({ clientId: d.id, componentId: 'device', action, value }))
    .catch(err => console.warn(`[devices] ${action} not sent to ${d.id}: ${err.message}`))
const sendAlias = d => sendCommand(d, 'alias', d.name === d.id ? '' : d.name)
const sendBrightness = d => d.brightness !== undefined && sendCommand(d, 'brightness', d.brightness)
const registry = createDeviceRegistry({
  gatewayIds: [process.env.GATEWAY_CLIENT_ID || 'ble-gateway-01'],
  onOnline: d => {
    sendAlias(d)
    sendBrightness(d)
    notifyPanels([d.id])  // the newest message id, for its inbox's unread count
  }
})
const mqttAdapter = createMqttAdapter({
  url: process.env.MQTT_URL,
  onInbound: msg => {
    registry.onMessage(msg.clientId)
    try {
      const body = JSON.parse(msg.payload.toString())
      if (body?.eventType === 'provisioning_result') registry.onProvisioningResult(msg.clientId, body)
      // Brightness set on the panel (Settings > Brightness): kept, so the
      // console shows it and coming online doesn't undo it.
      if (body?.eventType === 'brightness' && body.componentId === 'device') registry.setBrightness(msg.clientId, body.value)
    } catch {}
    broker.onDeviceMessage(msg)
  },
  onResult: msg => deviceConfig.onResult(msg),
  onStatus: msg => registry.onStatus(msg.clientId, msg.payload),
  onTelemetry: msg => registry.onTelemetry(msg.clientId, msg.payload)
})
broker = wireBroker(mqttAdapter)
deviceConfig = buildDeviceConfigRouter(mqttAdapter, console, (id, body) => registry.onConfigResult(id, body))

// --- Dynamic Extension Engine (ch.7) ---
// Echo is a permanent diagnostic extension, not a POC-only stand-in — it
// stays installed alongside any future extension (e.g. Google Home, ch.8).
const extensionCtx = {
  state: stateEngine,
  commands: { dispatch: broker.dispatchCommand },
  // What a panel's config asks of the Core (its "weather": { "alerts" }).
  panels: { weatherAlerts: id => registry.weatherAlerts(id) },
  onlinePanels: () => registry.list().filter(d => d.status?.state === 'online').map(d => d.id),
  logger: console
}
loadExtension(echoExtension, extensionCtx)
// Demo backend for the device menu's tasks (esp32-c6-control ARCHITECTURE.md §6.3).
loadExtension(menuTasksExtension, extensionCtx)
loadExtension(weatherExtension, extensionCtx)
loadExtension(spotifyExtension, extensionCtx)
loadExtension(messagesExtension, extensionCtx)
startWifiWatch(console)  // the Pi's Wi-Fi watchdog events -> messages
app.use(spotifyRouter())
app.use(buildIntegrationsRouter())

// --- Device Setup & Provisioning Orchestrator (ch.4) ---
// ctx mirrors what extensions get (ch.7 §7.4) — self-driving strategies like
// ble-gateway use it to command a remote agent and listen for its report.
const orchestrator = createProvisioningOrchestrator(
  {
    'ble-wifi': bleWifiStrategy,
    'ble-gateway': bleGatewayStrategy
  },
  {
    state: stateEngine,
    commands: { dispatch: broker.dispatchCommand },
    logger: console
  }
)
app.use('/provisioning', buildProvisioningRouter(orchestrator))

// --- Web console API: devices, config library, catalog ---
const library = createConfigLibrary()
if (library.list().length === 0) {
  // First run: seed the library with the firmware's default menu.
  try {
    const firmwareDir = path.resolve(process.env.FIRMWARE_DIR || '../../esp32-c6-control/poc')
    const def = JSON.parse(fs.readFileSync(path.join(firmwareDir, 'data/config/default_config.json'), 'utf8'))
    library.create({ name: 'Default', description: 'The firmware default menu', config: def })
  } catch {}
}
// --- Game controllers on this machine (src/controllers) ---
const controllers = createControllers({ stateEngine, library, publish: mqttAdapter.publish })
broker.setLocalHandler(cmd => controllers.handleCommand(cmd))
// Pairing Bluetooth controllers and remotes from the console (before the
// /controllers/:id routes, so "bluetooth" isn't taken for an id).
const bluetooth = createBluetooth()
app.get('/controllers/bluetooth', async (req, res) => res.json(await bluetooth.status()))
app.post('/controllers/bluetooth/scan', async (req, res) => {
  bluetooth.startScan(Math.min(120, Math.max(10, Number(req.body?.seconds) || 60)))
  res.json(await bluetooth.status())
})
// Closing the console's panel (or dismissing a pairing's result).
app.post('/controllers/bluetooth/clear', async (req, res) => {
  bluetooth.clear({ resultOnly: req.body?.resultOnly === true })
  res.json(await bluetooth.status())
})
app.post('/controllers/bluetooth/stop', async (req, res) => {
  bluetooth.stopScan()
  res.json(await bluetooth.status())
})
// Starts pairing and answers at once; the console follows it in the status.
app.post('/controllers/bluetooth/pair', async (req, res) => {
  const address = String(req.body?.address ?? '').toUpperCase()
  const started = bluetooth.pair(address)
  started.catch(err => console.warn(`[bluetooth] pairing ${address}: ${err.message}`))
  // A refused start (bad address, already pairing) fails fast; a real
  // pairing keeps going.
  const quick = await Promise.race([started.then(() => null, err => err), new Promise(r => setTimeout(() => r(null), 300))])
  if (quick) return res.status(400).json({ error: quick.message })
  res.status(202).json(await bluetooth.status())
})
app.delete('/controllers/bluetooth/:address', async (req, res) => {
  try {
    await bluetooth.forget(String(req.params.address).toUpperCase())
    res.json(await bluetooth.status())
  } catch (err) {
    res.status(400).json({ error: err.message })
  }
})
// The Zepp OS watch app, through its companion service on the phone (src/watch).
// Watches are added and paired from the console (/watches).
const watches = createWatchRegistry({ library })
const watchRouter = buildWatchRouter({ library, controllers, watches })
app.use('/watch', watchRouter)
app.use(buildWatchAdminRouter({ watches }))
app.use(buildMessagesRouter())
app.get('/controllers', (req, res) => res.json({ controllers: controllers.list(), ops: OPS }))
app.patch('/controllers/:id', (req, res) => {
  const { alias, configId, bindings, labels, enabled } = req.body ?? {}
  if (enabled !== undefined && typeof enabled !== 'boolean') return res.status(400).json({ error: 'enabled must be true or false' })
  if (bindings !== undefined) {
    const err = validateBindings(bindings)
    if (err) return res.status(400).json({ error: err })
  }
  if (labels !== undefined) {
    const err = validateLabels(labels)
    if (err) return res.status(400).json({ error: err })
  }
  if (configId && !library.get(configId)) return res.status(400).json({ error: `No config "${configId}"` })
  const c = controllers.update(req.params.id, { alias, configId, bindings, labels, enabled })
  return c ? res.json(c) : res.sendStatus(404)
})
app.delete('/controllers/:id', (req, res) => (controllers.remove(req.params.id) ? res.sendStatus(204) : res.status(409).json({ error: 'Unknown, or connected right now' })))
app.post('/controllers/:id/test', async (req, res) => {
  if (!controllers.get(req.params.id)) return res.sendStatus(404)
  const { item, op } = req.body ?? {}
  res.json(await controllers.runItem(req.params.id, String(item ?? ''), String(op ?? '')))
})

app.use(buildConsoleRouter({
  registry,
  library,
  publishConfig: (id, doc) => deviceConfig.push(id, doc),
  dispatch: cmd => broker.dispatchCommand(cmd),
  sendAlias,
  sendBrightness,
  sceneNames: tuyaSceneNames,
  consoleMqtt: { path: '/mqtt', username: 'console', password: process.env.CONSOLE_MQTT_PASSWORD }
}))

// --- Device config push (esp32-c6-control docs/ARCHITECTURE.md §5.3) ---
app.use('/devices', deviceConfig.router)

// --- Debug-only state inspection (POC only — remove post-POC) ---
app.get('/debug/state/:clientId', (req, res) => {
  res.json(stateEngine.getAllForClient(req.params.clientId))
})

const port = process.env.PORT || 7000

// HTTPS, not plain HTTP: web-provisioner is served over HTTPS (needed for
// Web Bluetooth/camera off localhost — see its README), and a browser
// blocks fetch() calls from an HTTPS page to a plain-HTTP API as mixed
// content. Issued by a local CA, on demand — see src/devCert.js.
const { keyPath, certPath } = ensureDevCert()
const tlsOptions = { key: fs.readFileSync(keyPath), cert: fs.readFileSync(certPath) }

// Explicit host so this is reachable from another device on the same
// network (e.g. a phone running web-provisioner) — not just localhost.
const server = https.createServer(tlsOptions, app)
attachMqttBridge(server, { mqttUrl: process.env.MQTT_URL })
server.listen(port, '0.0.0.0', () => {
  console.log(`[core] listening on :${port}`)
  // The name (mDNS, from the hostname) is what passkeys need.
  console.log(`[core]   console: https://${os.hostname().toLowerCase()}.local:${port}/console/`)
  for (const ip of lanAddresses()) {
    console.log(`[core]   also reachable at https://${ip}:${port} from other devices on this network`)
  }
})

// Opt-in plain HTTP for the watch's routes only, on the home network: the
// Zepp phone app may not trust the Core's local CA (src/devCert.js) for the
// watch's requests. The watch routes check their own tokens; nothing else
// is served on it.
if (process.env.WATCH_HTTP_PORT) {
  const watchApp = express()
  watchApp.use(express.json())
  watchApp.get('/health', (req, res) => res.json({ status: 'ok' }))
  watchApp.use('/watch', watchRouter)
  http.createServer(watchApp).listen(Number(process.env.WATCH_HTTP_PORT), '0.0.0.0', () => {
    for (const ip of lanAddresses()) console.log(`[core]   watch (plain HTTP): http://${ip}:${process.env.WATCH_HTTP_PORT}`)
  })
}

// Answers panels looking for the broker when their saved address stops
// working (connectivity/discovery.js).
const stopAdvertising = answerDiscovery(process.env.MQTT_URL)
for (const sig of ['SIGINT', 'SIGTERM']) {
  process.once(sig, () => {
    stopAdvertising()
    controllers.stop()
    bluetooth.stop()
    watches.stop()
    // core/status "offline" goes out before the exit (panels show it at once).
    Promise.race([mqttAdapter.stop(), new Promise(r => setTimeout(r, 1000))]).finally(() => process.exit(0))
  })
}
