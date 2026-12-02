// Known devices, for the web console: every device the Core has seen on
// MQTT (presence on devices/<id>/status, any message or config result), with
// a display name and what it last reported. Saved in data/devices.json so the
// list survives Core restarts; live presence itself comes from the retained
// status topic, which the console also subscribes to directly.
//
// Provisioning gateways (ble-gateway-agent) are MQTT clients too, but not
// devices: they're kept here with kind "gateway" and listed apart (gateways()),
// with their recent provisioning results. A client is a gateway when its
// status says "kind": "gateway", or when it's the Core's GATEWAY_CLIENT_ID
// (so one that hasn't published a status yet is still recognised).
import fs from "node:fs";
import path from "node:path";

const FILE = path.resolve("data/devices.json");

const MAX_RESULTS = 10;  // provisioning results kept per gateway

// onOnline(device): called when a device (not a gateway) comes online, e.g.
// to send it its alias (commands aren't kept for offline devices).
export function createDeviceRegistry({ gatewayIds = [], onOnline = () => {}, logger = console } = {}) {
  const isGateway = (d) => d.status?.kind === "gateway" || gatewayIds.includes(d.id);
  let devices = {};
  try {
    devices = JSON.parse(fs.readFileSync(FILE, "utf8"));
  } catch {
    devices = {};
  }
  // Dashboard mode used to be a device setting; it's the config's now.
  for (const d of Object.values(devices)) delete d.dashboard;
  // Devices whose status arrived since the Core started.
  const heard = new Set();
  // Latest telemetry per device: memory only, it's stale after a restart.
  const telemetry = {};
  let saveTimer = null;
  const save = () => {
    clearTimeout(saveTimer);
    saveTimer = setTimeout(() => {
      fs.mkdirSync(path.dirname(FILE), { recursive: true });
      fs.writeFileSync(FILE, JSON.stringify(devices, null, 2));
    }, 500);
  };

  function touch(id) {
    const now = new Date().toISOString();
    const d = (devices[id] ??= { id, name: id, firstSeen: now });
    d.lastSeen = now;
    return d;
  }

  const sorted = () => Object.values(devices).sort((a, b) => (b.lastSeen ?? "").localeCompare(a.lastSeen ?? ""));

  return {
    // Devices (panels) only.
    list: () =>
      sorted()
        .filter((d) => !isGateway(d))
        .map((d) => (telemetry[d.id] ? { ...d, telemetry: telemetry[d.id] } : d)),
    gateways: () => sorted().filter(isGateway).map((d) => ({ ...d, kind: "gateway" })),
    get: (id) => (devices[id] && !isGateway(devices[id]) ? devices[id] : null),

    // A gateway's provisioning_result message:
    //   { value: sessionId, metadata: { outcome, deviceId? , reason? } }
    onProvisioningResult(id, body) {
      const d = touch(id);
      const m = body?.metadata ?? {};
      const r = { sessionId: String(body?.value ?? ""), outcome: m.outcome === "success" ? "success" : "failed", at: new Date().toISOString() };
      if (m.deviceId) r.deviceId = String(m.deviceId);
      if (m.reason) r.reason = String(m.reason).slice(0, 80);
      d.provisioning = [r, ...(d.provisioning ?? [])].slice(0, MAX_RESULTS);
      save();
    },

    // devices/<id>/telemetry: { up, cpu, heap: {...}, rssi, batt, temp, ... }
    onTelemetry(id, payload) {
      try {
        telemetry[id] = { ...JSON.parse(payload.toString()), at: new Date().toISOString() };
      } catch {}
    },

    // devices/<id>/status: {"state":"online"|"offline", ip, fw, configVersion}
    onStatus(id, payload) {
      let s;
      try {
        s = JSON.parse(payload.toString());
      } catch {
        return;
      }
      const d = touch(id);
      const was = d.status?.state;
      d.status = { ...s, at: new Date().toISOString() };
      if (s.configVersion !== undefined) d.configVersion = s.configVersion;
      if (was !== s.state) logger.log(`[devices] ${id} is ${s.state}`);
      save();
      // Coming online, or online the first time it's heard from since the
      // Core started (the saved state says online already).
      const first = !heard.has(id);
      heard.add(id);
      if (s.state === "online" && (was !== "online" || first) && !isGateway(d)) onOnline(d);
    },

    onMessage(id) {
      touch(id);
      save();
    },

    // Config results: which version the device actually runs.
    onConfigResult(id, body) {
      const d = touch(id);
      if (body.status === "applied" || body.status === "unchanged") d.configVersion = body.configVersion;
      d.lastConfigResult = { status: body.status, configVersion: body.configVersion, errors: body.errors ?? [], at: new Date().toISOString() };
      save();
    },

    // The console's "send config X": remembered per device.
    // weatherAlerts: the config's "weather": { "alerts" } (false turns the
    // Core's alert pushes to this panel off).
    onConfigSent(id, { libraryId, libraryVersion, configVersion, weatherAlerts = true }) {
      const d = touch(id);
      d.sentConfig = { libraryId, libraryVersion, configVersion, at: new Date().toISOString() };
      if (weatherAlerts === false) d.sentConfig.weatherAlerts = false;
      save();
    },

    // Whether this panel's config wants weather alerts (default yes).
    weatherAlerts: (id) => devices[id]?.sentConfig?.weatherAlerts !== false,

    // Screen brightness when awake, 5-100 % (the panel keeps it).
    setBrightness(id, percent) {
      if (!devices[id]) return null;
      devices[id].brightness = Math.max(5, Math.min(100, Math.round(Number(percent) || 100)));
      delete devices[id].dashboard;  // was a device setting; now the config's
      save();
      return devices[id];
    },

    rename(id, name) {
      if (!devices[id]) return null;
      devices[id].name = String(name).slice(0, 60) || id;
      save();
      return devices[id];
    },
  };
}
