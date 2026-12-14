// The Pi's Wi-Fi watchdog (deploy/pi/wifi.sh) as messages and stats. The
// watchdog runs as root every 2 minutes and leaves:
//   /var/lib/nodrige-wifi/events.log  one JSON line per event: down, up
//       (downFor s), reconnect / reload (why), recovered (after s)
//   /run/nodrige-wifi/stats.json      counters since boot, its last verdict
// New reconnect / reload / up events become messages (store.js), so the
// panels' inbox says why they were offline once they're back.
import fs from "node:fs";
import { addMessage, getMeta, setMeta } from "./store.js";

const EVENTS = process.env.WIFI_EVENTS_LOG || "/var/lib/nodrige-wifi/events.log";
const STATS = process.env.WIFI_STATS || "/run/nodrige-wifi/stats.json";
const POLL_MS = 20_000;

function readEvents() {
  let raw;
  try {
    raw = fs.readFileSync(EVENTS, "utf8");
  } catch {
    return [];
  }
  const out = [];
  for (const line of raw.split("\n")) {
    if (!line.trim()) continue;
    try {
      const e = JSON.parse(line);
      if (Number.isFinite(e.ts) && e.kind) out.push(e);
    } catch {}
  }
  return out;
}

function readStats() {
  try {
    return JSON.parse(fs.readFileSync(STATS, "utf8"));
  } catch {
    return null;
  }
}

const mins = (s) => {
  const m = Math.max(1, Math.round(s / 60));
  return m < 120 ? `${m} min` : `${Math.round(m / 6) / 10} h`;
};

function toMessage(e) {
  const at = new Date(e.ts * 1000).toISOString();
  switch (e.kind) {
    case "reconnect":
      return {
        at, source: "wifi", level: "warning", title: "Pi reconnected Wi-Fi",
        text: `The Core's Pi was connected but ${e.why ?? "not working"}, so it reconnected its Wi-Fi. Panels may have been offline until then.`,
      };
    case "reload":
      return {
        at, source: "wifi", level: "warning", title: "Pi reloaded Wi-Fi driver",
        text: `A reconnect didn't fix it (${e.why ?? "still broken"}), so the Pi reloaded its Wi-Fi driver.`,
      };
    case "up":
      return {
        at, source: "wifi", level: "info", title: `Pi was off Wi-Fi ${mins(e.downFor ?? 0)}`,
        text: `The Core's Pi lost its Wi-Fi connection for ${mins(e.downFor ?? 0)} (router restart or signal) and reconnected by itself.`,
      };
    default:
      return null;
  }
}

// Events not turned into messages yet: those after the last one seen
// ({ ts, n }: n events at that second already taken).
function poll(logger) {
  const events = readEvents();
  const seen = getMeta("wifi");
  const last = events.at(-1);
  if (!seen) {
    // First run: what's already in the log is history, not news.
    setMeta("wifi", last ? { ts: last.ts, n: events.filter((e) => e.ts === last.ts).length } : { ts: 0, n: 0 });
    return;
  }
  let skipSame = seen.n;
  const fresh = events.filter((e) => {
    if (e.ts < seen.ts) return false;
    if (e.ts === seen.ts && skipSame > 0) {
      skipSame--;
      return false;
    }
    return true;
  });
  if (!fresh.length) return;
  for (const e of fresh) {
    const m = toMessage(e);
    if (m) {
      addMessage(m);
      logger.log(`[wifi] ${e.kind}: message "${m.title}"`);
    }
  }
  setMeta("wifi", { ts: last.ts, n: events.filter((e) => e.ts === last.ts).length });
}

export function startWifiWatch(logger = console) {
  const tick = () => {
    try {
      poll(logger);
    } catch (err) {
      logger.log(`[wifi] reading the watchdog's events failed: ${err.message}`);
    }
  };
  tick();
  setInterval(tick, POLL_MS).unref?.();
}

// For the console's Wi-Fi page.
export function wifiStatus() {
  const events = readEvents();
  const now = Date.now() / 1000;
  const windows = { day: 86_400, week: 7 * 86_400, month: 30 * 86_400 };
  const counts = {};
  for (const [name, span] of Object.entries(windows)) {
    const c = { down: 0, reconnect: 0, reload: 0, downSeconds: 0 };
    for (const e of events) {
      if (now - e.ts > span) continue;
      if (e.kind in c) c[e.kind]++;
      if (e.kind === "up") c.downSeconds += e.downFor ?? 0;
    }
    counts[name] = c;
  }
  return {
    installed: fs.existsSync(STATS) || events.length > 0,
    stats: readStats(),
    counts,
    firstEvent: events[0]?.ts ?? null,
    events: events.slice(-200).reverse(),
  };
}
