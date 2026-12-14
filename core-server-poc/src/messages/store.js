// System messages for the panels' Messages inbox (esp32-c6-control
// ARCHITECTURE.md §6.4) and the console: the Core's own notices, such as
// the Pi having to reconnect its Wi-Fi. Kept in data/messages.json, newest
// last, at most MAX. Ids only grow, so a panel tells what's new by the
// highest id it has seen.
import fs from "node:fs";
import path from "node:path";

const FILE = path.resolve("data/messages.json");
const MAX = 100;

let db = load();
const listeners = new Set();

function load() {
  try {
    const d = JSON.parse(fs.readFileSync(FILE, "utf8"));
    return { nextId: d.nextId ?? 1, items: d.items ?? [], meta: d.meta ?? {} };
  } catch {
    return { nextId: 1, items: [], meta: {} };
  }
}

function save() {
  fs.mkdirSync(path.dirname(FILE), { recursive: true });
  fs.writeFileSync(FILE + ".tmp", JSON.stringify(db, null, 2));
  fs.renameSync(FILE + ".tmp", FILE);
}

// { source: "wifi", level: "info" | "warning", title, text, at? }
export function addMessage({ source = "system", level = "info", title, text = "", at }) {
  const m = { id: db.nextId++, at: at ?? new Date().toISOString(), source, level, title: String(title), text: String(text) };
  db.items.push(m);
  if (db.items.length > MAX) db.items = db.items.slice(-MAX);
  save();
  for (const fn of listeners) fn(m);
  return m;
}

export const onMessage = (fn) => listeners.add(fn);
export const latestId = () => db.nextId - 1;
export const listMessages = () => [...db.items].reverse(); // newest first
export const getMessage = (id) => db.items.find((m) => m.id === Number(id)) ?? null;

export function removeMessage(id) {
  const before = db.items.length;
  db.items = db.items.filter((m) => m.id !== Number(id));
  if (db.items.length === before) return false;
  save();
  return true;
}

export function clearMessages() {
  db.items = [];
  save();
}

// Small bookkeeping for the message sources (e.g. the last Wi-Fi event read).
export const getMeta = (key) => db.meta[key];
export function setMeta(key, value) {
  db.meta[key] = value;
  save();
}
