// Game controllers on the Core's machine (e.g. a PS Move navigation
// controller paired with the Pi): each control (button, D-pad direction,
// stick direction) can run an item from a config's menu: a scene or other
// task, a switch (toggle / on / off), a level (up / down a step, like
// brightness), or a player (play-pause, next, previous, volume).
//
// Actions run as the same task events panels send (eventType "task" on the
// State Engine), so every integration that serves panels serves controllers
// too. Replies come back as commands addressed to "controller-<id>", which
// the broker hands to handleCommand() here instead of MQTT.
//
// Triggers: "press" and "hold" (held 600 ms). A control with only a press
// action runs it on the way down; with a hold action too, press runs on
// release if it wasn't held. Level steps and player volume repeat while
// held.
//
// Saved in data/controllers.json: { "<id>": { alias, configId, bindings:
// [{ control, trigger, item, op }], name, lastSeen } }.
//
// Live, for the console (MQTT, the console may read core/#):
//   core/controllers/input   { id, control, down }
//   core/controllers/action  { id, control, trigger, item, op, status, message }
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { controlsFor, controllerId, listGamepads, openGamepad } from "./evdev.js";

const FILE = path.resolve("data/controllers.json");
const SCAN_MS = 3000;
const HOLD_MS = 600;
// A second press within this long after the first's release is a double
// press. Only controls with a double action wait for it: their single press
// runs this much later.
const DOUBLE_MS = 350;
const REPEAT_AFTER_MS = 400, REPEAT_EVERY_MS = 200;
// A held level (brightness...) sweeps its whole range in this long, however
// fast the lights answer: each step goes to where the level should be by
// then. (Volume, which has no level to aim for, repeats its step.)
const SWEEP_MS = 4000;
const REPLY_MS = 10000;

export const OPS = {
  task: ["run"],
  switch: ["toggle", "on", "off"],
  // up_20 / down_20: a fifth of the level's range per press (20 % brightness).
  level: ["up", "down", "up_20", "down_20"],
  player: ["toggle", "next", "prev", "vol_up", "vol_down"],
};
const REPEATS = new Set(["level:up", "level:down", "level:up_20", "level:down_20", "player:vol_up", "player:vol_down"]);

function findNode(nodes, id) {
  for (const n of nodes ?? []) {
    if (n.id === id) return n;
    const hit = findNode(n.children, id);
    if (hit) return hit;
  }
  return null;
}

export const TRIGGERS = ["press", "hold", "double"];

// A controller's own names for its controls ("Netflix" for key-393): an
// object control -> name, at most 64, names up to 24 characters. An empty
// name drops it (back to the built-in name).
export function validateLabels(labels) {
  if (!labels || typeof labels !== "object" || Array.isArray(labels)) return "labels must be an object";
  const entries = Object.entries(labels);
  if (entries.length > 64) return "at most 64 labels";
  for (const [control, name] of entries) {
    if (!/^[a-z0-9-]{1,32}$/.test(control)) return `bad control ${JSON.stringify(control)}`;
    if (typeof name !== "string" || name.trim().length > 24) return `the name for ${control} must be text of at most 24 characters`;
  }
  return null;
}

export function validateBindings(bindings) {
  if (!Array.isArray(bindings) || bindings.length > 64) return "bindings must be a list of at most 64";
  for (const b of bindings) {
    if (!b || typeof b !== "object") return "each binding must be an object";
    if (typeof b.control !== "string" || !/^[a-z0-9-]{1,32}$/.test(b.control)) return `bad control ${JSON.stringify(b.control)}`;
    if (!TRIGGERS.includes(b.trigger)) return `trigger must be one of ${TRIGGERS.join(", ")} (${b.control})`;
    if (typeof b.item !== "string" || !b.item || b.item.length > 64) return `bad item for ${b.control}`;
    if (!Object.values(OPS).flat().includes(b.op)) return `bad op ${JSON.stringify(b.op)} for ${b.control}`;
  }
  const seen = new Set();
  for (const b of bindings) {
    const k = `${b.control}:${b.trigger}`;
    if (seen.has(k)) return `${b.control} has two ${b.trigger} actions`;
    seen.add(k);
  }
  return null;
}

export function createControllers({ stateEngine, library, publish = () => {}, logger = console, listDevices = listGamepads, file = FILE }) {
  let saved = {};
  try {
    saved = JSON.parse(fs.readFileSync(file, "utf8"));
  } catch {}
  const save = () => {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, JSON.stringify(saved, null, 2));
  };

  const live = new Map();     // id -> { g, dev, controls:Set, timers:Map }
  const pending = new Map();  // requestId -> resolve
  const switches = new Map(); // `${id}:${item}` -> "on" | "off" (when the Core can't read it)

  // --- Running items ----------------------------------------------------------
  // clientId: "controller-<id>", or another client the Core runs items for
  // (a watch, src/watch). Replies to it come back through handleCommand().
  const runTask = (clientId, node, taskId, payload) =>
    new Promise((resolve) => {
      const requestId = crypto.randomBytes(4).toString("hex");
      const t = setTimeout(() => {
        pending.delete(requestId);
        resolve({ status: "error", message: "No answer" });
      }, REPLY_MS);
      pending.set(requestId, (r) => {
        clearTimeout(t);
        resolve(r ?? { status: "ok" });
      });
      stateEngine.upsert({
        clientId,
        componentId: node.id,
        eventType: "task",
        value: requestId,
        metadata: { taskId, expectsResult: true, payload: { ...payload, taskId, requestId } },
        timestamp: new Date().toISOString(),
      });
    });

  // For a held level: known is the level the last step left (no need to read
  // it again), and sweep { from, ms } where it started and for how long it's
  // been held, to place this step along the sweep.
  async function runItem(id, item, op, opts) {
    const ctl = saved[id];
    const config = ctl?.configId ? library.get(ctl.configId)?.config : null;
    if (!config) return { status: "error", message: "Pick a config for this controller" };
    if (!findNode(config.menu, item)) return { status: "error", message: `No item "${item}" in ${ctl.configId}` };
    return runAs(`controller-${id}`, config, item, op, opts);
  }

  // Runs a config item for any client the Core acts for, not only a paired
  // controller: the watch (src/watch) uses it with its own clientId.
  // op "set" (a level, to `value`) and "volume" (a player, to `value`) aren't
  // in OPS: no controller button can carry a value; the watch can.
  async function runAs(clientId, config, item, op, { known, sweep, value } = {}) {
    const id = clientId; // (the name the code below has always used)
    const node = findNode(config.menu, item);
    if (!node) return { status: "error", message: `No item "${item}"` };
    const type = node.type;
    if (type === "level" && op === "set") {
      const lv = node.level ?? {};
      const lo = lv.min ?? 0, hi = lv.max ?? 100;
      if (typeof value !== "number" || !Number.isFinite(value)) return { status: "error", message: "set needs a value" };
      return runTask(id, node, lv.taskId, { level: Math.max(lo, Math.min(hi, Math.round(value))) });
    }
    if (type === "player" && op === "volume") {
      if (typeof value !== "number" || !Number.isFinite(value)) return { status: "error", message: "volume needs a value" };
      return runTask(id, node, node.player?.taskId, { cmd: "volume", volume: Math.max(0, Math.min(100, Math.round(value))) });
    }
    if (!OPS[type]?.includes(op)) return { status: "error", message: `${node.label ?? item} can't ${op}` };

    if (type === "task") {
      const p = node.task?.payload ?? {};
      return runTask(id, node, p.taskId ?? node.id, p);
    }
    if (type === "switch") {
      const spec = node.switch ?? {};
      const key = `${id}:${item}`;
      let state = op;
      if (op === "toggle") {
        let now = switches.get(key);
        const onScene = spec.on?.tuyaScene;
        if (spec.state?.taskId) {
          // A switch with its own state task (e.g. Spotify's Liked).
          const { taskId, ...rest } = spec.state;
          const r = await runTask(id, node, taskId, rest);
          if (r.status === "ok" && (r.state === "on" || r.state === "off")) now = r.state;
        } else if (onScene) {
          const r = await runTask(id, node, "switch-state", { onScene });
          if (r.status === "ok" && (r.state === "on" || r.state === "off")) now = r.state;
        }
        state = now === "on" ? "off" : "on";
      }
      const p = spec.payload ?? {};
      const r = await runTask(id, node, p.taskId ?? node.id, { ...p, state, ...(spec[state] ?? {}) });
      if (r.status === "ok") switches.set(key, state);
      return { ...r, ...(r.status === "ok" && { state }), message: r.message ?? `${node.label}: ${state}` };
    }
    if (type === "level") {
      const lv = node.level ?? {};
      const lo = lv.min ?? 0, hi = lv.max ?? 100;
      const big = op === "up_20" || op === "down_20";
      const step = big ? Math.max(1, Math.round((hi - lo) / 5)) : (lv.step ?? 5);
      const sign = op === "up" || op === "up_20" ? 1 : -1;
      const cur = typeof known === "number" ? { status: "ok", level: known } : await runTask(id, node, lv.taskId, {});
      if (cur.status !== "ok" || typeof cur.level !== "number") return { status: "error", message: cur.message ?? "Couldn't read the level" };
      let delta = step;
      if (sweep) {
        // Where the sweep should be by now, but never short of one step on.
        const target = sweep.from + sign * Math.round(((hi - lo) * sweep.ms) / SWEEP_MS);
        delta = Math.max(step, sign * (target - cur.level));
      }
      const level = Math.max(lo, Math.min(hi, cur.level + sign * delta));
      if (level === cur.level) return { status: "ok", message: `${node.label}: ${level}${lv.unit ?? ""}`, level };
      return runTask(id, node, lv.taskId, { level });
    }
    if (type === "player") return runTask(id, node, node.player?.taskId, { cmd: op });
    return { status: "error", message: `Can't run a ${type}` };
  }

  // What an item shows right now, without changing it: a switch's state, a
  // level's value, a player's song. Read the same way runAs reads before it
  // acts; a switch the Core can't read reports the last state set from here.
  async function readAs(clientId, config, item) {
    const node = findNode(config.menu, item);
    if (!node) return { status: "error", message: `No item "${item}"` };
    if (node.type === "switch") {
      const spec = node.switch ?? {};
      let r = null;
      if (spec.state?.taskId) {
        const { taskId, ...rest } = spec.state;
        r = await runTask(clientId, node, taskId, rest);
      } else if (spec.on?.tuyaScene) {
        r = await runTask(clientId, node, "switch-state", { onScene: spec.on.tuyaScene });
      }
      if (r?.status === "ok" && (r.state === "on" || r.state === "off")) {
        switches.set(`${clientId}:${item}`, r.state);
        return { status: "ok", state: r.state };
      }
      const known = switches.get(`${clientId}:${item}`);
      return known ? { status: "ok", state: known, guessed: true } : { status: "error", message: r?.message ?? "Unknown" };
    }
    if (node.type === "level") {
      const lv = node.level ?? {};
      const r = await runTask(clientId, node, lv.taskId, {});
      return r.status === "ok" ? { status: "ok", level: r.level, min: lv.min ?? 0, max: lv.max ?? 100, unit: lv.unit ?? "" } : r;
    }
    if (node.type === "player") {
      const r = await runTask(clientId, node, node.player?.taskId, { cmd: "state" });
      if (r.status !== "ok") return r;
      // volume: the playing device's, 0-100, or null when it has no volume control.
      // progress / duration: the song's position and length in ms, or null.
      const ms = (v) => (typeof v === "number" && Number.isFinite(v) && v >= 0 ? Math.round(v) : null);
      return { status: "ok", active: r.active !== false, playing: Boolean(r.playing), song: r.song ?? "", by: r.by ?? "", volume: typeof r.volume === "number" ? r.volume : null, progress: ms(r.progress), duration: ms(r.duration), message: r.message ?? "" };
    }
    return { status: "error", message: `A ${node.type} has nothing to read` };
  }

  async function fire(id, control, trigger, opts) {
    if (saved[id]?.enabled === false) return null;  // disabled meanwhile (a held ramp, a pending tap)
    const b = saved[id]?.bindings?.find((x) => x.control === control && x.trigger === trigger);
    if (!b) return null;
    const r = await runItem(id, b.item, b.op, opts).catch((err) => ({ status: "error", message: err.message }));
    const x = opts?.sweep ? ` (held ${(opts.sweep.ms / 1000).toFixed(1)} s)` : "";
    logger.log(`[controllers] ${saved[id]?.alias || saved[id]?.name || id} ${control} ${trigger}: ${b.item} ${b.op}${x} -> ${r.status} ${r.message ?? ""}`);
    publish("core/controllers/action", { id, control, trigger, item: b.item, op: b.op, status: r.status, message: r.message ?? "" });
    return r;
  }

  // --- Input: press / hold / repeat ---------------------------------------------
  function onControl(id, dev, { control, down }) {
    publish("core/controllers/input", { id, control, down });
    dev.controls.add(control);
    // Remember controls as they're seen: a remote's buttons are only known
    // once pressed, and the console lists them while it's away.
    if (saved[id] && !(saved[id].controls ?? []).includes(control)) {
      saved[id].controls = [...(saved[id].controls ?? []), control];
      save();
    }
    // Disabled: its controls still show in the console (to name and map
    // them), but run nothing.
    if (saved[id]?.enabled === false) return void halt(dev, control);
    const bindings = saved[id]?.bindings ?? [];
    const press = bindings.find((b) => b.control === control && b.trigger === "press");
    const hold = bindings.find((b) => b.control === control && b.trigger === "hold");
    const double = bindings.find((b) => b.control === control && b.trigger === "double");
    const t = dev.timers.get(control) ?? {};
    const repeats = (b) => REPEATS.has(`${typeOf(id, b.item)}:${b.op}`);
    if (down) {
      const tap = dev.taps.get(control);
      dev.taps.delete(control);
      clearTimeout(tap?.timer);
      Object.assign(t, { downAt: Date.now(), released: false, held: false, ramped: false, doubled: false, first: undefined });
      dev.timers.set(control, t);
      // The second press of a double: its action, and nothing else for it.
      if (double && tap) {
        t.doubled = true;
        void fire(id, control, "double");
        return;
      }
      if (hold) {
        t.hold = setTimeout(() => {
          t.held = true;
          if (repeats(hold)) ramp(id, control, "hold", t, 0);
          else void fire(id, control, "hold");
        }, HOLD_MS);
      } else if (press) {
        // With a double action the press waits for the release (and the
        // double window); held long enough, a repeating one still ramps.
        if (!double) t.first = fire(id, control, "press");
        if (repeats(press)) ramp(id, control, "press", t, REPEAT_AFTER_MS);
      }
    } else {
      t.released = true;
      clearTimeout(t.hold);
      clearTimeout(t.repeat);
      dev.timers.delete(control);
      if (t.doubled || t.held || t.ramped) return;
      if (double) {
        // A tap: a double if another press follows soon, else the press.
        const timer = setTimeout(() => {
          dev.taps.delete(control);
          if (press) void fire(id, control, "press");
        }, DOUBLE_MS);
        dev.taps.set(control, { timer });
      } else if (hold && press) {
        void fire(id, control, "press");
      }
    }
  }
  // Stops what a control (or, without one, every control) has in progress:
  // a hold timer, a ramp, a tap waiting for its double.
  function halt(dev, control) {
    for (const [c, t] of dev.timers) {
      if (control && c !== control) continue;
      t.released = true;
      clearTimeout(t.hold);
      clearTimeout(t.repeat);
      dev.timers.delete(c);
    }
    for (const [c, tap] of dev.taps) {
      if (control && c !== control) continue;
      clearTimeout(tap.timer);
      dev.taps.delete(c);
    }
  }
  // Repeats a level / volume action while the control stays down, one step
  // at a time (each waits for the last, so none read the same old level),
  // with steps growing the longer it's held.
  function ramp(id, control, trigger, t, after) {
    const pause = (ms) => new Promise((r) => (t.repeat = setTimeout(r, ms)));
    const levelOf = (r) => (r?.status === "ok" && typeof r.level === "number" ? r.level : undefined);
    void (async () => {
      await pause(after);
      if (t.released) return;
      t.ramped = true;
      // The sweep runs from the level the first step left, timed from when
      // the hold began (slow lights then catch up in bigger steps).
      const at = t.downAt + (trigger === "hold" ? HOLD_MS : REPEAT_AFTER_MS);
      let known = levelOf(await t.first);
      let sweep = known === undefined ? undefined : { from: known, at };
      while (!t.released) {
        const r = await fire(id, control, trigger, { known, sweep: sweep && { from: sweep.from, ms: Date.now() - sweep.at } });
        known = levelOf(r);
        if (!sweep && known !== undefined) sweep = { from: known, at };
        if (t.released) break;
        await pause(REPEAT_EVERY_MS);
      }
    })();
  }
  const typeOf = (id, item) => {
    const c = saved[id]?.configId && library.get(saved[id].configId)?.config;
    return c ? findNode(c.menu, item)?.type : undefined;
  };

  // --- Finding controllers --------------------------------------------------------
  const denied = new Map();  // device path -> when reading it was first refused
  let retry = null;
  function scan() {
    for (const g of listDevices()) {
      const id = controllerId(g);
      const dev = live.get(id);
      if (dev?.readers.has(g.path)) continue;
      try {
        fs.accessSync(g.path, fs.constants.R_OK);
        denied.delete(g.path);
      } catch {
        // A new device node is root's for a moment before udev gives it to
        // the "input" group: look again shortly (a Bluetooth remote may
        // only stay connected for seconds), and only complain if it lasts.
        const since = denied.get(g.path) ?? Date.now();
        denied.set(g.path, since);
        if (Date.now() - since > 3000) {
          logger.warn(`[controllers] ${g.name}: can't read ${g.path} (the Core's user needs the "input" group)`);
        } else {
          clearTimeout(retry);
          retry = setTimeout(scan, 400);
        }
        continue;
      }
      if (dev) attach(id, dev, g);  // another device of the same controller
      else connect(id, g);
    }
  }
  function connect(id, g) {
    const dev = { g, controls: new Set(), timers: new Map(), taps: new Map(), readers: new Map() };
    live.set(id, dev);
    saved[id] = { bindings: [], ...saved[id], name: g.name, product: g.product, kind: g.kind ?? "gamepad", lastSeen: new Date().toISOString() };
    save();
    logger.log(`[controllers] ${g.name} connected (${id})`);
    publish("core/controllers/input", { id, connected: true });
    attach(id, dev, g);
  }
  function attach(id, dev, g) {
    const reader = openGamepad(g, logger);
    dev.readers.set(g.path, reader);
    reader.on("control", (e) => onControl(id, dev, e));
    reader.once("close", () => {
      dev.readers.delete(g.path);
      if (dev.readers.size || live.get(id) !== dev) return;
      for (const t of dev.timers.values()) {
        clearTimeout(t.hold);
        clearTimeout(t.repeat);
      }
      for (const tap of dev.taps.values()) clearTimeout(tap.timer);
      live.delete(id);
      if (saved[id]) {
        saved[id].lastSeen = new Date().toISOString();
        save();
      }
      logger.log(`[controllers] ${dev.g.name} disconnected (${id})`);
      publish("core/controllers/input", { id, connected: false });
    });
  }
  const timer = setInterval(scan, SCAN_MS);
  timer.unref?.();
  scan();

  // --- API ------------------------------------------------------------------------
  const view = (id) => {
    const c = saved[id];
    const dev = live.get(id);
    const known = (c.bindings ?? []).map((b) => b.control);
    const kind = c.kind ?? dev?.g.kind ?? "gamepad";
    const controls = [...new Set([...controlsFor(c.product ?? dev?.g.product, kind), ...(c.controls ?? []), ...known, ...(dev ? dev.controls : [])])];
    return {
      id,
      name: c.name ?? id,
      alias: c.alias ?? "",
      connected: Boolean(dev),
      address: dev?.g.uniq || (/^[0-9a-f]{12}$/.test(id) ? id.match(/../g).join(":") : ""),
      lastSeen: c.lastSeen ?? null,
      configId: c.configId ?? "",
      bindings: c.bindings ?? [],
      labels: c.labels ?? {},
      enabled: c.enabled !== false,
      controls,
      kind,
    };
  };

  return {
    list: () => Object.keys(saved).map(view),
    get: (id) => (saved[id] ? view(id) : null),
    update(id, patch) {
      if (!saved[id]) return null;
      const next = { ...saved[id] };
      if (patch.alias !== undefined) next.alias = String(patch.alias).trim().slice(0, 40);
      if (patch.configId !== undefined) next.configId = String(patch.configId);
      if (patch.bindings !== undefined) next.bindings = patch.bindings.map(({ control, trigger, item, op }) => ({ control, trigger, item, op }));
      if (patch.enabled !== undefined) {
        next.enabled = Boolean(patch.enabled);
        if (!next.enabled && live.has(id)) halt(live.get(id));
      }
      if (patch.labels !== undefined) {
        next.labels = Object.fromEntries(Object.entries(patch.labels).map(([c, n]) => [c, n.trim()]).filter(([, n]) => n));
      }
      saved[id] = next;
      save();
      return view(id);
    },
    remove(id) {
      if (!saved[id] || live.has(id)) return false;
      delete saved[id];
      save();
      return true;
    },
    test: (id, control, trigger) => fire(id, control, trigger),
    runItem,
    runAs,
    readAs,
    // From the broker: replies to the tasks above (controllers', and those
    // run for other local clients such as the watch).
    handleCommand(cmd) {
      if (!/^(controller|watch)-/.test(String(cmd.clientId))) return false;
      if (cmd.action === "task_result") pending.get(cmd.correlationId)?.(cmd.result);
      pending.delete(cmd.correlationId);
      return true;
    },
    stop() {
      clearInterval(timer);
      clearTimeout(retry);
      for (const dev of live.values()) for (const r of dev.readers.values()) r.close();
    },
  };
}
