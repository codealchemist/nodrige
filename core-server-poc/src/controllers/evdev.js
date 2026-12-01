// Game controllers through Linux's input layer (evdev): no native module,
// just /proc/bus/input/devices to find them and /dev/input/eventN to read
// them (the Core's user needs the `input` group, which Raspberry Pi OS's
// first user has).
//
// A Bluetooth controller (e.g. Sony's PS Move navigation controller, through
// the kernel's hid-sony driver) appears as an input device with a joystick
// handler (jsN) when it connects and disappears when it disconnects. Its
// `Uniq` is its Bluetooth address, which identifies it across connections.
//
// Emits control-level events: { control, down } for buttons and the D-pad,
// and the analog stick as four virtual buttons (stick-up/down/left/right)
// that go down past 60 % deflection and up again under 35 %.
import { EventEmitter } from "node:events";
import { spawn } from "node:child_process";
import fs from "node:fs";

const EV_KEY = 1, EV_ABS = 3;

// evdev key codes -> control names (input-event-codes.h). Names follow the
// PlayStation layout; other gamepads map onto the same codes.
const KEYS = {
  0x130: "cross", 0x131: "circle", 0x133: "triangle", 0x134: "square",
  0x136: "l1", 0x137: "r1", 0x138: "l2", 0x139: "r2",
  0x13a: "select", 0x13b: "start", 0x13c: "ps", 0x13d: "l3", 0x13e: "r3",
  0x220: "up", 0x221: "down", 0x222: "left", 0x223: "right",
  // Remotes (camera shutters, media buttons, TV remotes) are Bluetooth
  // keyboards. A TV remote's arrows are the keyboard's, named like the D-pad.
  28: "enter", 113: "mute", 114: "volume-down", 115: "volume-up",
  163: "next-song", 164: "play-pause", 165: "previous-song", 212: "camera",
  103: "up", 108: "down", 105: "left", 106: "right", 353: "ok",
  158: "back", 172: "home", 139: "menu", 127: "menu", 116: "power", 142: "sleep",
  217: "search", 582: "voice", 358: "info", 377: "tv", 402: "channel-up", 403: "channel-down",
  207: "play", 119: "pause", 128: "stop", 168: "rewind", 208: "fast-forward",
};
const ABS_X = 0, ABS_Y = 1, ABS_RX = 3, ABS_RY = 4, ABS_HAT0X = 16, ABS_HAT0Y = 17;

// What a PS Move navigation controller has, in a sensible order (the
// console lists these even before they're pressed).
export const NAV_CONTROLS = [
  "cross", "circle", "l1", "l2", "l3", "ps",
  "up", "down", "left", "right",
  "stick-up", "stick-down", "stick-left", "stick-right",
];
// A full gamepad (DualShock 3 / 4, DualSense): select/start are Share and
// Options on a DualShock 4; rstick-* is the right stick.
export const PAD_CONTROLS = [
  "cross", "circle", "square", "triangle", "l1", "r1", "l2", "r2", "l3", "r3", "select", "start", "ps",
  "up", "down", "left", "right",
  "stick-up", "stick-down", "stick-left", "stick-right",
  "rstick-up", "rstick-down", "rstick-left", "rstick-right",
];
// Sony's navigation controller (054c:042f) has only the first set. A remote's
// buttons aren't known until pressed (the Core remembers each one it sees).
export const controlsFor = (product, kind = "gamepad") =>
  kind === "remote" ? [] : String(product).toLowerCase() === "042f" ? NAV_CONTROLS : PAD_CONTROLS;

// 32-bit Linux (the Pi Zero's armv6) uses 16-byte input events, 64-bit 24.
const EVENT_SIZE = ["arm", "ia32", "mips", "mipsel", "ppc"].includes(process.arch) ? 16 : 24;

// Controllers from /proc/bus/input/devices: gamepads (a joystick handler) and
// remotes, i.e. Bluetooth keyboard-type devices such as a camera shutter
// button (bus 0005, a keyboard handler, no joystick one). One controller can
// be several devices (a remote's keys and its media keys) with the same Uniq.
export function listGamepads(text) {
  if (text === undefined) {
    try {
      text = fs.readFileSync("/proc/bus/input/devices", "utf8");
    } catch {
      return [];  // not Linux
    }
  }
  const out = [];
  for (const block of text.split(/\n\s*\n/)) {
    const get = (p) => block.match(new RegExp(`^${p}: (.*)$`, "m"))?.[1] ?? "";
    const handlers = get("H").replace(/^Handlers=/, "").trim().split(/\s+/);
    const event = handlers.find((h) => /^event\d+$/.test(h));
    const ids = Object.fromEntries([...get("I").matchAll(/(\w+)=(\w+)/g)].map((m) => [m[1], m[2]]));
    const gamepad = handlers.some((h) => /^js\d+$/.test(h));
    const remote = !gamepad && ids.Bus === "0005" && handlers.includes("kbd");
    if (!event || !(gamepad || remote)) continue;
    const name = get("N").replace(/^Name="?|"$/g, "");
    // Sony controllers also register motion sensors and the touchpad as
    // separate devices.
    if (/motion sensors|touchpad/i.test(name)) continue;
    const uniq = get("U").replace(/^Uniq=/, "").trim().toLowerCase();
    out.push({ event, path: `/dev/input/${event}`, name, uniq, vendor: ids.Vendor, product: ids.Product, kind: gamepad ? "gamepad" : "remote" });
  }
  return out;
}

// A stable id: the Bluetooth address when there is one, else vendor:product.
export const controllerId = (g) => (g.uniq ? g.uniq.replace(/:/g, "") : `${g.vendor}-${g.product}-${g.event}`);

// Reads one device until it goes away. Emits "control" { control, down }
// and "close".
export function openGamepad(g, logger = console) {
  const em = new EventEmitter();
  const held = new Set();
  const set = (control, down) => {
    if (down === held.has(control)) return;
    if (down) held.add(control);
    else held.delete(control);
    em.emit("control", { control, down });
  };
  // The stick: 0-255 with 128 at rest on Sony controllers; other ranges
  // are normalised by the first values seen staying around the middle.
  const axis = { [ABS_X]: 128, [ABS_Y]: 128, [ABS_RX]: 128, [ABS_RY]: 128 };
  const stick = (xCode, yCode, prefix) => {
    const x = (axis[xCode] - 128) / 127, y = (axis[yCode] - 128) / 127;
    for (const [name, v] of [["left", -x], ["right", x], ["up", -y], ["down", y]]) {
      if (v > 0.6) set(`${prefix}-${name}`, true);
      else if (v < 0.35) set(`${prefix}-${name}`, false);
    }
  };
  // Read through `cat`: a device read blocks until the next event, and Node
  // does file reads on its thread pool, so reading /dev/input directly would
  // hold a pool thread per controller and keep the Core from exiting (exit
  // waits for those threads). A pipe from a child is evented, and stopping
  // is killing it.
  let buf = Buffer.alloc(0);
  const child = spawn("cat", [g.path], { stdio: ["ignore", "pipe", "pipe"] });
  const stream = child.stdout;
  let errText = "";
  child.stderr.on("data", (d) => (errText += d));
  stream.on("data", (chunk) => {
    buf = buf.length ? Buffer.concat([buf, chunk]) : chunk;
    let off = 0;
    for (; off + EVENT_SIZE <= buf.length; off += EVENT_SIZE) {
      const base = off + EVENT_SIZE - 8;  // type u16, code u16, value s32 after the timestamp
      const type = buf.readUInt16LE(base), code = buf.readUInt16LE(base + 2), value = buf.readInt32LE(base + 4);
      if (type === EV_KEY && KEYS[code] && value !== 2) set(KEYS[code], value === 1);
      else if (type === EV_KEY && !KEYS[code] && value !== 2) set(`key-${code}`, value === 1);
      else if (type === EV_ABS && (code === ABS_X || code === ABS_Y)) {
        axis[code] = value;
        stick(ABS_X, ABS_Y, "stick");
      } else if (type === EV_ABS && (code === ABS_RX || code === ABS_RY)) {
        axis[code] = value;
        stick(ABS_RX, ABS_RY, "rstick");
      } else if (type === EV_ABS && code === ABS_HAT0X) {
        set("left", value < 0);
        set("right", value > 0);
      } else if (type === EV_ABS && code === ABS_HAT0Y) {
        set("up", value < 0);
        set("down", value > 0);
      }
    }
    buf = buf.subarray(off);
  });
  let closed = false;
  const done = (message) => {
    if (closed) return;
    closed = true;
    // A controller that switches off goes away with "No such device".
    if (message && !/no such device/i.test(message)) logger.warn(`[controllers] ${g.name}: ${message.trim()}`);
    for (const c of [...held]) set(c, false);
    em.emit("close");
  };
  child.on("error", (err) => done(err.message));
  child.on("close", (code, signal) => done(code || (signal && signal !== "SIGTERM") ? errText || `reader exited (${code ?? signal})` : ""));
  em.close = () => child.kill();
  return em;
}
