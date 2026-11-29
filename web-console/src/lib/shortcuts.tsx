// Keyboard shortcuts: pages declare theirs with useShortcuts(), one window
// listener runs them, and "?" lists what works on the current page.
//
// Keys are written like "mod+shift+z": mod is ⌘ on a Mac and Ctrl elsewhere;
// the key is KeyboardEvent.key, lowercased ("arrowup", "delete", "?"...).
// While typing in a field, shortcuts are off unless they set inInput (⌘S,
// Escape), so the field's own editing keys keep working. ⌘C with text
// selected on the page is left to the browser, so copying text still works.
import { useEffect, useRef, useState, useSyncExternalStore } from "react";

export interface Shortcut {
  keys: string | string[];
  label: string;        // for the help list
  run: (e: KeyboardEvent) => void;
  when?: boolean;       // false: listed, but off for now
  inInput?: boolean;    // also while typing in a field
  hidden?: boolean;     // works, not listed (an alternative key)
  priority?: number;    // checked before the others (the help list's Esc)
}

export const isMac = typeof navigator !== "undefined" && /Mac|iPhone|iPad/.test(navigator.platform);

// --- The active shortcuts, for the listener and the help list -------------
type Group = { title: string; items: Shortcut[] };
const groups = new Map<number, Group>();
let version = 0;
const listeners = new Set<() => void>();
const changed = () => {
  version++;
  for (const l of listeners) l();
};
let nextId = 1;
let helpOpen = false;  // while the help list is up, only its own keys work

function matches(spec: string, e: KeyboardEvent): boolean {
  const parts = spec.split("+");
  const key = parts.pop()!;
  const mods = new Set(parts);
  const mod = isMac ? e.metaKey : e.ctrlKey;
  if (mods.has("mod") !== mod) return false;
  if (mods.has("alt") !== e.altKey) return false;
  // Shift is part of keys like "?"; only check it when the spec names it or
  // when the key is a letter or a named key.
  const named = key.length > 1 || /[a-z]/.test(key);
  if (named && mods.has("shift") !== e.shiftKey) return false;
  if (isMac && e.ctrlKey) return false;  // Ctrl isn't a modifier here on a Mac
  return e.key.toLowerCase() === key;
}

function typing(t: EventTarget | null): boolean {
  if (!(t instanceof HTMLElement)) return false;
  return t.isContentEditable || ["INPUT", "TEXTAREA", "SELECT"].includes(t.tagName);
}

function onKeyDown(e: KeyboardEvent) {
  if (e.defaultPrevented || e.isComposing) return;
  const inField = typing(e.target);
  // Newest group first: a page's keys win over the app's.
  const all = [...groups.entries()]
    .sort((a, b) => b[0] - a[0])
    .flatMap(([, g]) => g.items)
    .sort((a, b) => (b.priority ?? 0) - (a.priority ?? 0));
  for (const s of all) {
    if (s.when === false) continue;
    if (helpOpen && !s.priority) continue;
    if (inField && !s.inInput) continue;
    const specs = Array.isArray(s.keys) ? s.keys : [s.keys];
    if (!specs.some((k) => matches(k, e))) continue;
    if (specs.some((k) => /^mod\+c$|^mod\+x$/.test(k)) && window.getSelection()?.toString()) return;
    e.preventDefault();
    s.run(e);
    return;
  }
}

if (typeof window !== "undefined") window.addEventListener("keydown", onKeyDown);
// Dev: a hot reload of this file must not leave the old listener behind.
import.meta.hot?.dispose(() => window.removeEventListener("keydown", onKeyDown));

// Registers a page's shortcuts while it's mounted. The list is re-read on
// every render (through a ref), so run() always sees current state.
export function useShortcuts(title: string, items: Shortcut[]) {
  const ref = useRef({ title, items });
  ref.current = { title, items };
  useEffect(() => {
    const k = nextId++;
    groups.set(k, {
      get title() {
        return ref.current.title;
      },
      get items() {
        return ref.current.items;
      },
    });
    changed();
    return () => {
      groups.delete(k);
      changed();
    };
  }, []);
}

// --- Help list (?) ---------------------------------------------------------
export function keyLabel(spec: string): string {
  return spec
    .split("+")
    .map((p) =>
      ({
        mod: isMac ? "⌘" : "Ctrl",
        shift: isMac ? "⇧" : "Shift",
        alt: isMac ? "⌥" : "Alt",
        arrowup: "↑",
        arrowdown: "↓",
        arrowleft: "←",
        arrowright: "→",
        enter: "Enter",
        escape: "Esc",
        delete: "Delete",
        backspace: "⌫",
      })[p] ?? (p.length === 1 ? p.toUpperCase() : p)
    )
    .join(isMac ? "" : "+");
}

export function ShortcutHelp() {
  const [open, setOpen] = useState(false);
  useSyncExternalStore(
    (l) => (listeners.add(l), () => listeners.delete(l)),
    () => version
  );
  useShortcuts("Anywhere", [
    { keys: "?", label: "Show these shortcuts", run: () => setOpen((o) => !o), priority: 1 },
    { keys: "escape", label: "Close this list", run: () => setOpen(false), when: open, inInput: true, hidden: true, priority: 1 },
  ]);
  helpOpen = open;
  if (!open) return null;
  const list = [...groups.entries()]
    .sort((a, b) => b[0] - a[0])
    .map(([, g]) => ({ title: g.title, items: g.items.filter((s) => !s.hidden) }))
    .filter((g) => g.items.length)
    .sort((a, b) => Number(a.title === "Anywhere") - Number(b.title === "Anywhere"));  // the page's own first
  return (
    <div className="shortcut-help" role="dialog" aria-label="Keyboard shortcuts" onClick={() => setOpen(false)}>
      <div className="shortcut-panel" onClick={(e) => e.stopPropagation()}>
        <div className="card-head">
          <strong>Keyboard shortcuts</strong>
          <button className="icon-only subtle" onClick={() => setOpen(false)} aria-label="Close">×</button>
        </div>
        {list.map((g) => (
          <section key={g.title}>
            <h2>{g.title}</h2>
            <dl>
              {g.items.map((s) => (
                <div key={s.label}>
                  <dt>
                    {(Array.isArray(s.keys) ? s.keys : [s.keys]).map((k) => (
                      <kbd key={k}>{keyLabel(k)}</kbd>
                    ))}
                  </dt>
                  <dd>{s.label}</dd>
                </div>
              ))}
            </dl>
          </section>
        ))}
        <p className="muted small">Off while typing in a field, except Save and Esc.</p>
      </div>
    </div>
  );
}

// Arrow-key selection over a list of ids: keeps a valid selection as the
// list changes. Returns [selected, select, move(delta)].
export function useListSelection(ids: string[]) {
  const [sel, setSel] = useState<string | null>(null);
  const current = sel && ids.includes(sel) ? sel : null;
  const move = (delta: number) => {
    if (!ids.length) return;
    const i = current ? ids.indexOf(current) : delta > 0 ? -1 : ids.length;
    const next = ids[Math.max(0, Math.min(ids.length - 1, i + delta))];
    setSel(next);
    requestAnimationFrame(() => document.querySelector(`[data-sel-id="${CSS.escape(next)}"]`)?.scrollIntoView({ block: "nearest" }));
  };
  return [current, setSel, move] as const;
}

export async function copyText(text: string): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    return false;
  }
}
