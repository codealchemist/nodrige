// Watches, and how each one pairs: the phone asks, the console approves.
//
// 0. In the console (Watches), "Add a watch" opens a listening window of
//    LISTEN_MS. Outside it the Core turns every pairing request away, and the
//    first request it takes closes it: one tap in the console, one request.
// 1. The watch app's settings page (in the Zepp phone app) taps Pair: its
//    companion service sends POST /watch/pair/request and gets a request id,
//    a secret only it knows, and a 4-digit match number it shows.
// 2. The console shows that request with the same number, so you approve
//    the phone you're holding. Approving makes a new watch, or
//    re-pairs an existing one, with the name and config picked there.
// 3. The companion service polls its request (with the secret) and collects
//    the watch's own token, once. The token opens only the /watch routes
//    (src/watch/index.js); only its SHA-256 is stored. Re-pairing replaces
//    an existing watch's token; removing a watch revokes it.
//
// Requests live in memory for REQUEST_MS. Since only a listening console takes
// one, nobody on the network can flood it; MAX_PENDING is a last cap.
//
// Saved in data/watches.json:
//   { "<id>": { name, configId, createdAt, pairedAt, tokenHash, lastSeen } }
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";

const FILE = path.resolve("data/watches.json");
export const REQUEST_MS = 10 * 60 * 1000;
export const LISTEN_MS = 2 * 60 * 1000;
const MAX_PENDING = 5;
const SEEN_SAVE_MS = 60 * 1000;

const hash = (token) => crypto.createHash("sha256").update(token).digest("hex");
const same = (a, b) => typeof a === "string" && typeof b === "string" && a.length === b.length && crypto.timingSafeEqual(Buffer.from(a), Buffer.from(b));
const err = (message, status) => Object.assign(new Error(message), { status });

export function createWatchRegistry({ library, file = FILE, logger = console } = {}) {
  let saved = {};
  try {
    saved = JSON.parse(fs.readFileSync(file, "utf8"));
  } catch {}
  const save = () => {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, JSON.stringify(saved, null, 2));
  };

  // id -> { id, secret, check, from, createdAt, expiresAt, status, token?, watchId?, name? }
  const requests = new Map();
  // Until when the console listens for a pairing request (0: it doesn't).
  let listenUntil = 0;
  const listening = () => listenUntil > Date.now();
  let seenDirty = false;
  const timer = setInterval(() => {
    const now = Date.now();
    for (const [id, r] of requests) if (r.expiresAt <= now) requests.delete(id);
    if (seenDirty) save();
    seenDirty = false;
  }, SEEN_SAVE_MS);
  timer.unref?.();

  const live = (r) => r && r.expiresAt > Date.now();
  const view = (id) => {
    const w = saved[id];
    return {
      id,
      name: w.name,
      configId: w.configId,
      createdAt: w.createdAt,
      paired: Boolean(w.tokenHash),
      pairedAt: w.pairedAt ?? null,
      lastSeen: w.lastSeen ?? null,
    };
  };
  const cleanName = (name) => String(name ?? "").trim().slice(0, 40);
  const checkConfig = (configId) => {
    if (!library.get(configId)) throw err(`No config "${configId}"`, 400);
  };
  const newId = (name) => {
    const base = name.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "") || "watch";
    let id = base;
    for (let i = 2; saved[id]; i++) id = `${base}-${i}`;
    return id;
  };

  return {
    list: () => Object.keys(saved).map(view).sort((a, b) => a.createdAt.localeCompare(b.createdAt)),
    get: (id) => (saved[id] ? view(id) : null),

    update(id, { name, configId } = {}) {
      if (!saved[id]) return null;
      if (configId !== undefined) checkConfig(configId);
      if (name !== undefined && cleanName(name)) saved[id].name = cleanName(name);
      if (configId !== undefined) saved[id].configId = configId;
      save();
      return view(id);
    },

    remove(id) {
      if (!saved[id]) return false;
      delete saved[id];
      save();
      logger.log(`[watch] removed ${id}`);
      return true;
    },

    // --- Pairing ---------------------------------------------------------------

    // The console's "Add a watch": take the next request, for ms.
    listen(ms = LISTEN_MS) {
      listenUntil = Date.now() + Math.min(Math.max(Number(ms) || LISTEN_MS, 10_000), 10 * 60 * 1000);
      logger.log("[watch] listening for a pairing request");
      return { until: new Date(listenUntil).toISOString() };
    },
    stopListening() {
      listenUntil = 0;
    },
    listening: () => (listening() ? new Date(listenUntil).toISOString() : null),

    // From the phone (no sign-in). from: what the console shows about who asked.
    // Only while the console listens; the first one ends the listening.
    request({ from = "" } = {}) {
      if (!listening()) throw err("The console isn't waiting for a watch. In the nodrige console, open Watches and tap Add a watch, then tap Pair here.", 403);
      const pending = [...requests.values()].filter((r) => live(r) && r.status === "pending");
      if (pending.length >= MAX_PENDING) throw err("Too many pairing requests are waiting. Approve or deny them in the console first.", 429);
      const id = crypto.randomBytes(8).toString("hex");
      const used = new Set(pending.map((r) => r.check));
      let check;
      do check = String(crypto.randomInt(1000, 10000));
      while (used.has(check));
      const r = {
        id,
        secret: crypto.randomBytes(24).toString("hex"),
        check,
        from: String(from).slice(0, 60),
        createdAt: Date.now(),
        expiresAt: Date.now() + REQUEST_MS,
        status: "pending",
      };
      requests.set(id, r);
      listenUntil = 0;
      logger.log(`[watch] pairing request ${check}${r.from ? ` from ${r.from}` : ""}: approve it in the console (Watches)`);
      return { id, secret: r.secret, check, expiresAt: new Date(r.expiresAt).toISOString() };
    },

    // The phone checks on its request. The token is handed over once.
    poll(id, secret) {
      const r = requests.get(String(id));
      if (!live(r) || !same(r.secret, String(secret ?? ""))) return { status: "expired" };
      if (r.status !== "approved") return { status: r.status };
      requests.delete(r.id);
      return { status: "approved", token: r.token, watchId: r.watchId, name: r.name };
    },

    // The phone gave up (Cancel): gone from the console.
    cancel(id, secret) {
      const r = requests.get(String(id));
      if (!live(r) || !same(r.secret, String(secret ?? "")) || r.status !== "pending") return false;
      requests.delete(r.id);
      return true;
    },

    // For the console: what's waiting (never the secret).
    requests: () =>
      [...requests.values()]
        .filter((r) => live(r) && r.status === "pending")
        .sort((a, b) => a.createdAt - b.createdAt)
        .map((r) => ({ id: r.id, check: r.check, from: r.from, createdAt: new Date(r.createdAt).toISOString(), expiresAt: new Date(r.expiresAt).toISOString() })),

    // watchId: re-pair that watch; otherwise a new watch named `name`.
    approve(requestId, { watchId, name, configId = "default" } = {}) {
      const r = requests.get(String(requestId));
      if (!live(r) || r.status !== "pending") throw err("That request expired or was already answered.", 404);
      let id = watchId;
      if (id) {
        if (!saved[id]) throw err(`No watch "${id}"`, 400);
      } else {
        checkConfig(configId);
        const n = cleanName(name) || "Watch";
        id = newId(n);
        saved[id] = { name: n, configId, createdAt: new Date().toISOString() };
      }
      const token = crypto.randomBytes(24).toString("hex");
      const w = saved[id];
      w.tokenHash = hash(token);
      w.pairedAt = new Date().toISOString();
      w.lastSeen = w.pairedAt;
      save();
      Object.assign(r, { status: "approved", token, watchId: id, name: w.name });
      logger.log(`[watch] "${w.name}" (${id}) paired (request ${r.check})`);
      return view(id);
    },

    deny(requestId) {
      const r = requests.get(String(requestId));
      if (!live(r) || r.status !== "pending") return false;
      r.status = "denied";
      logger.log(`[watch] pairing request ${r.check} denied`);
      return true;
    },

    // The watch a bearer token belongs to, or null. Marks it seen.
    byToken(token) {
      if (!token) return null;
      const h = hash(token);
      const id = Object.keys(saved).find((k) => same(saved[k].tokenHash, h));
      if (!id) return null;
      saved[id].lastSeen = new Date().toISOString();
      seenDirty = true;
      return { id, ...saved[id] };
    },

    stop() {
      clearInterval(timer);
      if (seenDirty) save();
    },
  };
}
