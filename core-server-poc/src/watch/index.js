// The watch: a Zepp OS app (nodrige/watch-app) that shows a config's menu
// and runs its items. The watch can't reach the network itself; its
// companion service in the Zepp phone app calls these routes over the home
// Wi-Fi, so they are plain request/response (no MQTT, no WebSocket).
//
// Items run exactly as a paired game controller runs them (src/controllers:
// runAs / readAs), as task events from clientId "watch-<watch id>", so every
// integration that serves panels serves the watch too.
//
// Who's asking: a paired watch sends its own token (./registry.js) and gets
// the config the console picked for it. The console's token or a passkey
// session works too, for testing: then ?config= / the body's config and the
// X-Watch-Id header say which.
//
// Pairing (no token; the console's approval is the proof):
//   POST /watch/pair/request  { from? }  -> { id, secret, check, expiresAt }
//   GET  /watch/pair/request/:id  (X-Pair-Secret: <secret>)
//        -> { status: "pending" | "denied" | "expired" }
//           or { status: "approved", token, watchId, name }, once
//   DELETE /watch/pair/request/:id  (X-Pair-Secret)  -> withdraws it
//   GET  /watch/view?config=<id>&have=<version>
//        -> { configId, version, name, items: [WatchItem] }, or
//           { unchanged: true, version } when the watch already has it
//   GET  /watch/state?config=<id>&items=<id>,<id>
//        -> { states: { <item>: { status, state | level | playing... } } }
//   POST /watch/run  { config, item, op, value? }   (value: a level's "set",
//                                                    a player's "volume")
//        -> { status, message, ...the item's state after it ran }
//
// WatchItem: { id, label, kind, ops, icon?, confirm?, children? }. kind is
// the config item's type (task | switch | level | player | folder); panel-only
// pages (settings, the inbox, the panel's own Weather and Volume pages) are
// left out. icon is the panel's icon name (the watch app ships the same
// icons); confirm { text, yes } means the watch asks for a second tap.
//
// The console's side (behind its sign-in), buildWatchAdminRouter:
//   GET    /watches                          -> [watch]
//   GET    /watches/requests                 -> { listening: until | null, requests }
//   POST   /watches/listen                   -> { until }: take the next request
//   DELETE /watches/listen                   -> stop listening
//   POST   /watches/requests/:id/approve { name, configId } | { watchId }
//          -> the new (or re-paired) watch
//   POST   /watches/requests/:id/deny
//   PATCH  /watches/:id { name?, configId? }
//   DELETE /watches/:id                      -> its token stops working
import { Router } from "express";
import { verifyToken } from "../identity/verifyToken.js";

const DEFAULT_CONFIG = process.env.WATCH_CONFIG || "default";
// Reads go to cloud integrations (Tuya, Spotify): a watch polling every few
// seconds shouldn't turn into a cloud call every few seconds per item.
const READ_CACHE_MS = 2500;
const MAX_ITEMS = 12;

const OPS = {
  task: ["run"],
  switch: ["toggle", "on", "off"],
  level: ["up_20", "down_20", "set"],
  player: ["toggle", "prev", "next", "vol_up", "vol_down", "volume"],
};

const READABLE = new Set(["switch", "level", "player"]);

function findNode(nodes, id) {
  for (const n of nodes ?? []) {
    if (n.id === id) return n;
    const hit = findNode(n.children, id);
    if (hit) return hit;
  }
  return null;
}
const kindOf = (entry, item) => findNode(entry.config?.menu, item)?.type;

const extras = (n) => ({
  ...(typeof n.icon === "string" && { icon: n.icon }),
  ...(n.confirm && { confirm: { text: String(n.confirm.text ?? ""), yes: String(n.confirm.yes ?? "") } }),
});

function compileItems(nodes) {
  const out = [];
  for (const n of nodes ?? []) {
    if (n.type === "folder") {
      if (n.binding) continue; // the panel's message inbox
      const children = compileItems(n.children);
      if (children.length) out.push({ id: n.id, label: n.label ?? n.id, kind: "folder", ops: [], ...extras(n), children });
    } else if (OPS[n.type]) {
      out.push({ id: n.id, label: n.label ?? n.id, kind: n.type, ops: OPS[n.type], ...extras(n) });
    }
  }
  return out;
}

export function buildWatchRouter({ library, controllers, watches, logger = console }) {
  const router = Router();
  const cache = new Map(); // `${clientId}:${config}:${item}` -> { at, promise }

  router.post("/pair/request", (req, res) => {
    try {
      const from = String(req.body?.from ?? "").trim() || req.ip?.replace(/^::ffff:/, "") || "";
      res.status(201).json(watches.request({ from }));
    } catch (err) {
      res.status(err.status ?? 500).json({ error: err.message });
    }
  });
  router.get("/pair/request/:id", (req, res) => res.json(watches.poll(req.params.id, req.get("x-pair-secret"))));
  router.delete("/pair/request/:id", (req, res) => res.sendStatus(watches.cancel(req.params.id, req.get("x-pair-secret")) ? 204 : 404));

  // Everything else needs a watch's token, or the console's sign-in.
  router.use((req, res, next) => {
    const token = req.headers.authorization?.replace(/^Bearer\s+/i, "");
    const watch = watches.byToken(token);
    if (watch) {
      req.watch = watch;
      return next();
    }
    if (verifyToken(req.headers.authorization)) return next();
    res.status(401).json({ error: "This watch isn't paired (or was removed). Pair it again from the console." });
  });

  const clientIdOf = (req) =>
    `watch-${req.watch?.id ?? (String(req.get("x-watch-id") || "watch").replace(/[^a-z0-9-]/gi, "").slice(0, 32) || "watch")}`;
  // A paired watch always gets the config the console gave it.
  const configOf = (req, asked) => (req.watch ? req.watch.configId : String(asked || DEFAULT_CONFIG));
  const entryOf = (req, asked) => library.get(configOf(req, asked));

  function read(clientId, entry, item, fresh = false) {
    const k = `${clientId}:${entry.id}:${item}`;
    const hit = cache.get(k);
    if (!fresh && hit && Date.now() - hit.at < READ_CACHE_MS) return hit.promise;
    const promise = controllers.readAs(clientId, entry.config, item).catch((err) => ({ status: "error", message: err.message }));
    cache.set(k, { at: Date.now(), promise });
    return promise;
  }

  router.get("/view", (req, res) => {
    const entry = entryOf(req, req.query.config);
    if (!entry) return res.status(404).json({ error: `No config "${configOf(req, req.query.config)}"` });
    // Changing the watch's config in the console changes the id, not just
    // the version: compare both.
    const have = String(req.query.have ?? "");
    if (have && (have === `${entry.id}@${entry.version}` || (!req.watch && Number(have) === entry.version))) {
      return res.json({ unchanged: true, version: entry.version });
    }
    res.json({
      configId: entry.id,
      version: entry.version,
      tag: `${entry.id}@${entry.version}`,
      name: entry.name,
      watch: req.watch ? { id: req.watch.id, name: req.watch.name } : null,
      items: compileItems(entry.config?.menu),
    });
  });

  router.get("/state", async (req, res) => {
    const entry = entryOf(req, req.query.config);
    if (!entry) return res.status(404).json({ error: `No config "${configOf(req, req.query.config)}"` });
    const items = String(req.query.items ?? "").split(",").filter(Boolean).slice(0, MAX_ITEMS);
    const clientId = clientIdOf(req);
    // Tasks and folders have nothing to read.
    const results = await Promise.all(
      items.map((item) => (READABLE.has(kindOf(entry, item)) ? read(clientId, entry, item) : { status: "error", message: "Nothing to read" }))
    );
    res.json({ version: entry.version, tag: `${entry.id}@${entry.version}`, states: Object.fromEntries(items.map((item, i) => [item, results[i]])) });
  });

  router.post("/run", async (req, res) => {
    const { config, item, op, value } = req.body ?? {};
    const entry = entryOf(req, config);
    if (!entry) return res.status(404).json({ error: `No config "${configOf(req, config)}"` });
    if (typeof item !== "string" || typeof op !== "string") return res.status(400).json({ error: "item and op are required" });
    const clientId = clientIdOf(req);
    const r = await controllers.runAs(clientId, entry.config, item, op, { value }).catch((err) => ({ status: "error", message: err.message }));
    logger.log(`[watch] ${clientId} ${item} ${op} -> ${r.status} ${r.message ?? ""}`);
    // The item's state after it ran, so the watch doesn't wait for its next
    // poll: a switch says where it went; a level or player is read again.
    // Either way it replaces the cached read.
    const k = `${clientId}:${entry.id}:${item}`;
    let after = {};
    if (r.status === "ok" && r.state) {
      after = { status: "ok", state: r.state };
      cache.set(k, { at: Date.now(), promise: Promise.resolve(after) });
    } else if (r.status === "ok" && ["level", "player"].includes(kindOf(entry, item))) {
      const s = await read(clientId, entry, item, true);
      if (s.status === "ok") after = s;
    } else {
      cache.delete(k);
    }
    res.json({ ...after, ...r });
  });

  return router;
}

export function buildWatchAdminRouter({ watches }) {
  const router = Router();
  const fail = (res, err) => res.status(err.status ?? 500).json({ error: err.message });
  router.get("/watches", (req, res) => res.json(watches.list()));
  router.get("/watches/requests", (req, res) => res.json({ listening: watches.listening(), requests: watches.requests() }));
  router.post("/watches/listen", (req, res) => res.json(watches.listen(req.body?.ms)));
  router.delete("/watches/listen", (req, res) => {
    watches.stopListening();
    res.sendStatus(204);
  });
  router.post("/watches/requests/:id/approve", (req, res) => {
    try {
      res.json(watches.approve(req.params.id, req.body ?? {}));
    } catch (err) {
      fail(res, err);
    }
  });
  router.post("/watches/requests/:id/deny", (req, res) => (watches.deny(req.params.id) ? res.sendStatus(204) : res.sendStatus(404)));
  router.patch("/watches/:id", (req, res) => {
    try {
      const w = watches.update(req.params.id, req.body ?? {});
      return w ? res.json(w) : res.sendStatus(404);
    } catch (err) {
      fail(res, err);
    }
  });
  router.delete("/watches/:id", (req, res) => (watches.remove(req.params.id) ? res.sendStatus(204) : res.sendStatus(404)));
  return router;
}
