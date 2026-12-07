// Watches added from the console, and how each one pairs.
//
// Adding a watch makes a 6-digit pairing code (valid PAIR_MS). The watch
// app's settings page, in the Zepp phone app, sends the code to
// POST /watch/pair; the Core answers with a token of the watch's own, which
// only opens the /watch routes (src/watch/index.js), never the rest of the
// API. Only its SHA-256 is stored. A new code for a paired watch re-pairs it:
// the old token stops working once the new code is used. Removing the watch
// revokes its token.
//
// Saved in data/watches.json:
//   { "<id>": { name, configId, createdAt, pairedAt, tokenHash, lastSeen } }
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";

const FILE = path.resolve("data/watches.json");
export const PAIR_MS = 10 * 60 * 1000;
// Wrong codes allowed per minute, from anywhere: a million codes can't be
// guessed at this rate before one expires.
const MAX_FAILS_PER_MIN = 10;
const SEEN_SAVE_MS = 60 * 1000;

const hash = (token) => crypto.createHash("sha256").update(token).digest("hex");

export function createWatchRegistry({ library, file = FILE, logger = console } = {}) {
  let saved = {};
  try {
    saved = JSON.parse(fs.readFileSync(file, "utf8"));
  } catch {}
  const save = () => {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, JSON.stringify(saved, null, 2));
  };

  const codes = new Map(); // code -> { watchId, expiresAt }
  let fails = [];          // times of wrong codes in the last minute
  let seenDirty = false;
  const seenTimer = setInterval(() => {
    if (seenDirty) save();
    seenDirty = false;
  }, SEEN_SAVE_MS);
  seenTimer.unref?.();

  const codeFor = (id) => [...codes].find(([, c]) => c.watchId === id && c.expiresAt > Date.now());
  const view = (id) => {
    const w = saved[id];
    const pending = codeFor(id);
    return {
      id,
      name: w.name,
      configId: w.configId,
      createdAt: w.createdAt,
      paired: Boolean(w.tokenHash),
      pairedAt: w.pairedAt ?? null,
      lastSeen: w.lastSeen ?? null,
      pairing: pending ? { code: pending[0], expiresAt: new Date(pending[1].expiresAt).toISOString() } : null,
    };
  };

  function newCode(id) {
    for (const [code, c] of codes) if (c.watchId === id || c.expiresAt <= Date.now()) codes.delete(code);
    let code;
    do code = String(crypto.randomInt(0, 1_000_000)).padStart(6, "0");
    while (codes.has(code));
    codes.set(code, { watchId: id, expiresAt: Date.now() + PAIR_MS });
    return view(id);
  }

  const cleanName = (name) => String(name ?? "").trim().slice(0, 40);
  const checkConfig = (configId) => {
    if (!library.get(configId)) throw Object.assign(new Error(`No config "${configId}"`), { status: 400 });
  };

  return {
    list: () => Object.keys(saved).map(view).sort((a, b) => a.createdAt.localeCompare(b.createdAt)),
    get: (id) => (saved[id] ? view(id) : null),

    add({ name, configId = "default" } = {}) {
      checkConfig(configId);
      const n = cleanName(name) || "Watch";
      const base = n.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "") || "watch";
      let id = base;
      for (let i = 2; saved[id]; i++) id = `${base}-${i}`;
      saved[id] = { name: n, configId, createdAt: new Date().toISOString() };
      save();
      logger.log(`[watch] added "${n}" (${id})`);
      return newCode(id);
    },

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
      for (const [code, c] of codes) if (c.watchId === id) codes.delete(code);
      delete saved[id];
      save();
      logger.log(`[watch] removed ${id}`);
      return true;
    },

    newCode: (id) => (saved[id] ? newCode(id) : null),

    // POST /watch/pair: a code for a token, once. null with a reason when it
    // can't be used.
    pair(code) {
      const now = Date.now();
      fails = fails.filter((t) => now - t < 60_000);
      if (fails.length >= MAX_FAILS_PER_MIN) return { error: "Too many wrong codes. Wait a minute.", status: 429 };
      const c = codes.get(String(code ?? "").replace(/\D/g, ""));
      if (!c || c.expiresAt <= now || !saved[c.watchId]) {
        fails.push(now);
        return { error: "That code isn't valid. Check it, or make a new one in the console.", status: 400 };
      }
      codes.delete(String(code).replace(/\D/g, ""));
      const token = crypto.randomBytes(24).toString("hex");
      const w = saved[c.watchId];
      w.tokenHash = hash(token);
      w.pairedAt = new Date().toISOString();
      w.lastSeen = w.pairedAt;
      save();
      logger.log(`[watch] "${w.name}" (${c.watchId}) paired`);
      return { token, watchId: c.watchId, name: w.name };
    },

    // The watch a bearer token belongs to, or null. Marks it seen.
    byToken(token) {
      if (!token) return null;
      const h = hash(token);
      const id = Object.keys(saved).find((k) => saved[k].tokenHash && crypto.timingSafeEqual(Buffer.from(saved[k].tokenHash), Buffer.from(h)));
      if (!id) return null;
      saved[id].lastSeen = new Date().toISOString();
      seenDirty = true;
      return { id, ...saved[id] };
    },

    stop() {
      clearInterval(seenTimer);
      if (seenDirty) save();
    },
  };
}
