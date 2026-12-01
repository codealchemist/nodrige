// Pairing Bluetooth controllers and remotes from the console: scan, pair,
// forget. It drives BlueZ's bluetoothctl as the Core's own user, which BlueZ
// allows for all of this (no sudo). The one-time root setup (Bluetooth on,
// Sony controllers accepted, power keys ignored) stays in
// deploy/pi/bluetooth.sh; status() says whether the power-key part is done.
//
// A scan runs bluetoothctl's discovery for a minute and reads its [NEW] /
// [CHG] / [DEL] lines; names and types of devices it only knows by address
// come from `bluetoothctl info`, one at a time. Pairing keeps the scan going
// (BlueZ forgets a device it only saw while discovering once that stops),
// then pairs with no PIN (NoInputNoOutput, with bonding on just for it),
// trusts and connects it.
//
// PS3-era Sony controllers (DualShock 3, PS Move navigation controller) don't
// pair this way: deploy/pi/pair-nav.sh, over USB from the Mac.
import { spawn } from "node:child_process";
import fs from "node:fs";
import readline from "node:readline";

const ADDRESS = /^[0-9A-F]{2}(:[0-9A-F]{2}){5}$/;
const GUARD = "/etc/systemd/logind.conf.d/90-nodrige-keys.conf";
const SCAN_SECONDS = 60;
// How long Pair keeps asking a device that refuses (outside its pairing window).
const PAIR_TRY_MS = 40000;
const ANSI = /\x1b\[[0-9;]*[A-Za-z]|\r/g;
// What's worth listing first: game controllers, remotes, keyboards.
const LIKELY = /controller|gamepad|remote|\brc\b|shutter|selfie|xiaomi|dualsense|dualshock|joy-con|xbox|8bitdo|keyboard/i;

// Runs `bluetoothctl args…`, resolving { code, out } (colour codes removed).
function bluetoothctl(args, timeoutMs = 10000) {
  return new Promise((resolve) => {
    let out = "";
    let child;
    try {
      child = spawn("bluetoothctl", args, { stdio: ["ignore", "pipe", "pipe"] });
    } catch (err) {
      return resolve({ code: -1, out: err.message });
    }
    const timer = setTimeout(() => child.kill(), timeoutMs);
    child.stdout.on("data", (d) => (out += d));
    child.stderr.on("data", (d) => (out += d));
    child.on("error", (err) => {
      clearTimeout(timer);
      resolve({ code: -1, out: err.message });
    });
    child.on("close", (code) => {
      clearTimeout(timer);
      resolve({ code, out: out.replace(ANSI, "") });
    });
  });
}

// "0xffffffc4 (-60)" or "-60" -> -60.
const rssiOf = (v) => {
  const m = v?.match(/(-?\d+)\)?$/);
  return m ? Number(m[1]) : null;
};
// An interactive bluetoothctl with a default pairing agent, for pairing. A
// one-off `bluetoothctl --agent NoInputNoOutput pair …` leaves no agent to
// answer BlueZ's "accept this pairing?" (btmon: "No agent available for
// request"), so the Pi itself refuses the pairing, which BlueZ then reports
// as AuthenticationFailed. Every agent question gets a yes: pairing only
// runs when someone pressed Pair for that device.
function agentSession() {
  const child = spawn("bluetoothctl", [], { stdio: ["pipe", "pipe", "pipe"] });
  let text = "";
  let answered = 0;
  let listeners = [];
  const onData = (d) => {
    text += d.toString().replace(ANSI, "");
    // "Confirm passkey 123456 (yes/no):", "Accept pairing (yes/no):",
    // "Authorize service … (yes/no):"
    const q = text.slice(answered).search(/\(yes\/no\)/i);
    if (q >= 0) {
      answered = answered + q + 8;
      child.stdin.write("yes\n");
    }
    for (const l of [...listeners]) l();
  };
  child.stdout.on("data", onData);
  child.stderr.on("data", onData);
  child.on("error", () => {});
  return {
    // Sends a command; resolves with the first match of `pattern` in what
    // comes after it, or null after `ms`.
    ask(cmd, pattern, ms) {
      const from = text.length;
      child.stdin.write(`${cmd}\n`);
      return new Promise((resolve) => {
        const done = (v) => {
          clearTimeout(timer);
          listeners = listeners.filter((l) => l !== check);
          resolve(v);
        };
        const check = () => {
          const m = text.slice(from).match(pattern);
          if (m) done(m[0]);
        };
        const timer = setTimeout(() => done(null), ms);
        listeners.push(check);
        check();
      });
    },
    close() {
      try {
        child.stdin.write("quit\n");
      } catch {
        /* gone already */
      }
      setTimeout(() => child.kill(), 1500).unref?.();
    },
  };
}

const field = (out, name) => out.match(new RegExp(`^\\s*${name}: (.*)$`, "m"))?.[1]?.trim();
// BlueZ names a device it has no name for after its address ("AA-BB-…").
const realName = (name, address) => (name && name !== address.replace(/:/g, "-") ? name : null);

export function createBluetooth({ logger = console, run = bluetoothctl, session = agentSession } = {}) {
  // This scan's devices: address -> { address, name, rssi, icon, paired,
  // connected, liveAt, detailed }. liveAt: when it was last actually heard.
  const found = new Map();
  let scan = null;          // { child, startedAt, endsAt }
  let pairing = null;       // { address, name, steps: [{ text, ok }], done, ok }
  let paired = [];
  let pairedAt = 0;
  let powered = null;
  let available = true;
  const infoQueue = [];
  let infoBusy = false;

  async function details(address) {
    const { code, out } = await run(["info", address], 5000);
    if (code !== 0) return null;
    return {
      name: realName(field(out, "Name") ?? field(out, "Alias"), address),
      icon: field(out, "Icon") ?? null,
      paired: field(out, "Paired") === "yes",
      connected: field(out, "Connected") === "yes",
      rssi: rssiOf(field(out, "RSSI")),
    };
  }
  async function drainInfo() {
    if (infoBusy) return;
    infoBusy = true;
    while (infoQueue.length) {
      const address = infoQueue.shift();
      const d = found.get(address);
      if (!d || d.detailed) continue;
      const info = await details(address);
      // Not its RSSI: BlueZ keeps the last one even for a device that's gone.
      if (info) Object.assign(d, { name: info.name ?? d.name, icon: info.icon, paired: info.paired, connected: info.connected, detailed: true });
    }
    infoBusy = false;
  }
  // live: heard over the air during this scan. When a scan starts, BlueZ
  // re-announces every device it still remembers ([NEW] at once), including
  // ones long gone (a remote with its batteries out): those only count once
  // something new arrives from them (signal readings, advertising data).
  function see(address, patch = {}, live = true) {
    const d = found.get(address) ?? { address, name: null, rssi: null, icon: null, paired: false, connected: false, detailed: false, liveAt: 0 };
    Object.assign(d, patch);
    if (live) d.liveAt = Date.now();
    found.set(address, d);
    if (!d.detailed && !infoQueue.includes(address)) {
      infoQueue.push(address);
      void drainInfo();
    }
  }

  async function startScan(seconds = SCAN_SECONDS) {
    if (scan) {
      scan.endsAt = Math.max(scan.endsAt, Date.now() + seconds * 1000);
      return;
    }
    // What BlueZ remembers before the scan: it re-announces these at once,
    // whether or not they're still around. Anything else it announces is new
    // and really there (a remote put in pairing mode just before Scan).
    const pending = { child: null, startedAt: Date.now(), endsAt: Date.now() + seconds * 1000 };
    scan = pending;
    const known = new Set([...(await run(["devices"], 5000)).out.matchAll(/^Device ([0-9A-F:]{17})/gm)].map((m) => m[1]));
    if (scan !== pending) return;  // stopped meanwhile
    let child;
    try {
      child = spawn("bluetoothctl", ["--timeout", String(seconds), "scan", "on"], { stdio: ["ignore", "pipe", "pipe"] });
    } catch (err) {
      available = false;
      scan = null;
      logger.warn(`[bluetooth] can't scan: ${err.message}`);
      return;
    }
    // A new scan starts from nothing: no leftovers from the last one, and no
    // finished pairing's result.
    found.clear();
    infoQueue.length = 0;
    if (pairing?.done) pairing = null;
    const startedAt = Date.now();
    scan = { child, startedAt, endsAt: Math.max(pending.endsAt, startedAt + seconds * 1000) };
    child.on("error", (err) => {
      available = false;
      logger.warn(`[bluetooth] can't scan: ${err.message}`);
    });
    readline.createInterface({ input: child.stdout }).on("line", (raw) => {
      const line = raw.replace(ANSI, "");
      const m = line.match(/\[(NEW|CHG|DEL)\] Device ([0-9A-F:]{17}) ?(.*)$/);
      if (!m) return;
      const [, kind, address, rest] = m;
      if (kind === "DEL") return void found.delete(address);
      // A remembered device's [NEW] is BlueZ's memory, not the air.
      if (kind === "NEW") return see(address, { name: realName(rest.trim(), address) ?? found.get(address)?.name ?? null }, !known.has(address) || Date.now() - startedAt > 2500);
      if (/^RSSI: /.test(rest)) return see(address, { rssi: rssiOf(rest.slice(6)) });
      const name = rest.match(/^(?:Name|Alias): (.+)$/);
      if (name) return see(address, { name: realName(name[1].trim(), address) });
      const conn = rest.match(/^Connected: (yes|no)/);
      if (conn) return see(address, { connected: conn[1] === "yes" });
      const pair = rest.match(/^Paired: (yes|no)/);
      if (pair) see(address, { paired: pair[1] === "yes" });
    });
    child.on("close", () => {
      if (scan?.child === child) scan = null;
    });
    logger.log(`[bluetooth] scanning for ${seconds} s`);
  }
  function stopScan() {
    scan?.child?.kill();
    scan = null;
  }

  async function refreshPaired(force = false) {
    if (!force && Date.now() - pairedAt < 5000) return;
    pairedAt = Date.now();
    const { code, out } = await run(["devices", "Paired"], 5000);
    if (code === -1) {
      available = false;
      return;
    }
    const list = [];
    for (const m of out.matchAll(/^Device ([0-9A-F:]{17}) ?(.*)$/gm)) {
      const info = await details(m[1]);
      list.push({ address: m[1], name: info?.name ?? realName(m[2].trim(), m[1]), icon: info?.icon ?? null, connected: info?.connected ?? false });
    }
    paired = list;
    const show = await run(["show"], 5000);
    powered = show.code === 0 ? field(show.out, "Powered") === "yes" : null;
  }

  async function pair(address) {
    if (!ADDRESS.test(address)) throw new Error("Not a Bluetooth address");
    if (pairing && !pairing.done) throw new Error(`Already pairing ${pairing.name ?? pairing.address}`);
    const name = found.get(address)?.name ?? null;
    pairing = { address, name, steps: [], done: false, ok: false };
    let bt = null;  // the agent session
    const step = (text, ok = true) => {
      pairing.steps.push({ text, ok });
      logger.log(`[bluetooth] ${name ?? address}: ${text}`);
    };
    try {
      // Pairing needs the device in BlueZ's list, which needs the scan.
      await startScan(SCAN_SECONDS);
      for (let i = 0; i < 20 && !found.has(address); i++) await new Promise((r) => setTimeout(r, 500));
      // Like a TV looking for its remote: keep asking until it accepts.
      // Remotes such as Xiaomi's only accept within a short pairing window,
      // which their button combination opens, so the person can press Pair
      // first and then the buttons. Bonding on (BlueZ's "pairable") only while
      // pairing: Bluetooth LE remotes want a lasting bond, and off again
      // afterwards nothing else can pair with the Pi.
      bt = session();
      await bt.ask("agent NoInputNoOutput", /Agent registered|already registered/i, 5000);
      await bt.ask("default-agent", /Default agent request successful/i, 5000);
      await bt.ask("pairable on", /pairable on succeeded/i, 5000);
      const deadline = Date.now() + PAIR_TRY_MS;
      let attempt = 0;
      let why = "";
      step("Pairing… if it's a remote, hold its pairing buttons now");
      while (Date.now() < deadline) {
        attempt++;
        const r = await bt.ask(`pair ${address}`, /Pairing successful|Failed to pair: \S+|AlreadyExists|not available/i, 25000);
        if (r && /Pairing successful|AlreadyExists/i.test(r)) {
          why = "";
          break;
        }
        why = !r ? "no answer" : /not available/i.test(r) ? "not in range" : r.replace(/^Failed to pair: (org\.bluez\.Error\.)?/, "");
        // Not worth retrying: the request itself is wrong.
        if (/InvalidArguments|NotSupported/.test(why)) break;
        pairing.steps[pairing.steps.length - 1] = {
          text: `Pairing… attempt ${attempt} (${why}): hold its pairing buttons until the light blinks`,
          ok: true,
        };
        await new Promise((r) => setTimeout(r, 1500));
      }
      if (why) {
        step(`Couldn't pair after ${attempt} attempt${attempt === 1 ? "" : "s"}: ${why}. Is it in pairing mode (light blinking), and its TV or box switched off?`, false);
        // Forget the half-made entry, so the next attempt starts clean.
        await run(["remove", address], 10000);
        return pairing;
      }
      step(attempt > 1 ? `Paired (attempt ${attempt})` : "Paired");
      const t = await bt.ask(`trust ${address}`, /trust succeeded|Failed to set trusted|not available/i, 10000);
      const trusted = Boolean(t && /succeeded/i.test(t));
      step(trusted ? "Trusted (it reconnects by itself)" : "Couldn't mark it trusted", trusted);
      stopScan();  // connecting goes better without discovery running
      const c = await bt.ask(`connect ${address}`, /Connection successful|Already connected|Failed to connect: \S+|not available/i, 20000);
      const connected = Boolean(c && /successful|Already connected/i.test(c));
      step(connected ? "Connected" : "Paired, but not connected yet: press one of its buttons", connected);
      pairing.ok = true;
      return pairing;
    } finally {
      if (bt) {
        await bt.ask("pairable off", /pairable off succeeded/i, 5000);
        bt.close();
      }
      pairing.done = true;
      found.delete(address);
      await refreshPaired(true);
    }
  }

  async function forget(address) {
    if (!ADDRESS.test(address)) throw new Error("Not a Bluetooth address");
    const r = await run(["remove", address], 10000);
    await refreshPaired(true);
    if (!/removed/i.test(r.out)) throw new Error(r.out.trim().split("\n").pop() || "BlueZ didn't remove it");
    logger.log(`[bluetooth] forgot ${address}`);
  }

  async function status() {
    await refreshPaired();
    const pairedSet = new Set(paired.map((p) => p.address));
    const list = [...found.values()]
      .filter((d) => d.liveAt && !pairedSet.has(d.address) && !/^Panel-/i.test(d.name ?? ""))  // panels pair through the gateway
      .map((d) => ({ address: d.address, name: d.name, rssi: d.rssi, icon: d.icon, likely: Boolean(/^input-/.test(d.icon ?? "") || LIKELY.test(d.name ?? "")) }))
      .sort((a, b) => Number(b.likely) - Number(a.likely) || Number(Boolean(b.name)) - Number(Boolean(a.name)) || (b.rssi ?? -999) - (a.rssi ?? -999));
    return {
      available,
      powered,
      powerKeysIgnored: fs.existsSync(GUARD),
      scanning: Boolean(scan),
      scanEndsAt: scan ? new Date(scan.endsAt).toISOString() : null,
      found: list,
      paired,
      pairing,
    };
  }

  // The console closing its pairing panel: no scan, no results, no finished
  // pairing's steps. `resultOnly` just dismisses that pairing's result.
  function clear({ resultOnly = false } = {}) {
    if (pairing?.done) pairing = null;
    if (resultOnly) return;
    stopScan();
    found.clear();
    infoQueue.length = 0;
  }

  return { status, startScan, stopScan, pair, forget, clear, stop: stopScan };
}
