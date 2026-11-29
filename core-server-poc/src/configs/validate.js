// Panel config validation for the Core and the web console: the JSON Schema
// (shape and per-type fields) plus the checks a schema can't express (ids
// unique across the whole tree). The device still validates on arrival and
// reports the outcome; this catches mistakes before anything is sent.
import fs from "node:fs";
import Ajv from "ajv";

// The schema is re-read when its file changes, so editing it takes effect
// without restarting the Core. `schema` is the current one (GET /configs/schema).
const SCHEMA_FILE = new URL("./panel-config.schema.json", import.meta.url);
export let schema;
let check;
let loadedAt = 0;
function current() {
  const mtime = fs.statSync(SCHEMA_FILE).mtimeMs;
  if (mtime !== loadedAt) {
    const next = JSON.parse(fs.readFileSync(SCHEMA_FILE, "utf8"));
    check = new Ajv({ allErrors: true, strict: false }).compile(next);
    schema = next;
    loadedAt = mtime;
  }
  return check;
}
current();

// [] when valid; else readable messages with a JSON path, e.g.
// "/menu/2/task: must have required property 'payload'".
export function validateConfig(config) {
  const errors = [];
  const check = current();
  if (!check(config)) {
    for (const e of check.errors) {
      // if/then noise: only report the concrete failure.
      if (e.keyword === "if") continue;
      errors.push(`${e.instancePath || "/"}: ${e.message}${e.params?.allowedValues ? ` (${e.params.allowedValues.join(", ")})` : ""}`);
    }
  }
  const seen = new Map();
  const typeOf = new Map();
  const walk = (nodes, at) =>
    (nodes ?? []).forEach((n, i) => {
      const p = `${at}/${i}`;
      if (n?.id) {
        if (seen.has(n.id)) errors.push(`${p}/id: duplicate id "${n.id}" (also at ${seen.get(n.id)})`);
        else {
          seen.set(n.id, p);
          typeOf.set(n.id, n.type);
        }
      }
      if (Array.isArray(n?.children)) walk(n.children, `${p}/children`);
    });
  walk(config?.menu, "/menu");
  // Dashboard item pages must name a player or level in the menu.
  (config?.dashboard?.pages ?? []).forEach((pg, i) => {
    if (pg?.show !== "item" || !pg.item) return;
    const t = typeOf.get(pg.item);
    if (!t) errors.push(`/dashboard/pages/${i}/item: no menu item "${pg.item}"`);
    else if (t !== "player" && t !== "level") errors.push(`/dashboard/pages/${i}/item: "${pg.item}" is ${/^[aeiou]/.test(t) ? "an" : "a"} ${t}; must be a player or a level`);
  });
  return [...new Set(errors)];
}
