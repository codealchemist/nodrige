import { useEffect, useState } from "react";
import type { Catalog, MenuNode } from "../lib/api";
import { iconUrl } from "../lib/api";
import { NodeGlyph } from "../preview/symbols";
import { slugId } from "./menuTree";

type Props = {
  node: MenuNode;
  catalog?: Catalog;
  onChange: (n: MenuNode) => void;
  uniqueId: (base: string) => string;
};

export function Properties({ node, catalog, onChange, uniqueId }: Props) {
  const set = (patch: Partial<MenuNode>) => onChange({ ...node, ...patch });
  const scenes = catalog?.scenes ?? [];

  return (
    <div className="props">
      <datalist id="task-ids">{(catalog?.tasks ?? []).map((t) => <option key={t} value={t} />)}</datalist>
      <label>
        <span className="field-label">Label</span>
        <input
          value={node.label}
          maxLength={40}
          onChange={(e) => set({ label: e.target.value })}
          onBlur={() => {
            // A new item still has its placeholder id: follow the label.
            if (/^new-(task|switch|folder)(-\d+)?$|^about(-\d+)?$/.test(node.id) && node.label) set({ id: uniqueId(slugId(node.label)) });
          }}
        />
      </label>
      <label>
        <span className="field-label">ID <span className="hint">unique; the Core and the shortcut setting refer to it</span></span>
        <input value={node.id} onChange={(e) => set({ id: e.target.value.replace(/[^A-Za-z0-9_-]/g, "") })} />
      </label>

      {node.type !== "player" && <IconPicker value={node.icon} node={node} icons={catalog?.icons ?? []} onChange={(icon) => set({ icon })} />}

      {node.type === "task" && <TaskFields node={node} scenes={scenes} onChange={onChange} />}
      {node.type === "switch" && <SwitchFields node={node} scenes={scenes} onChange={onChange} />}
      {node.type === "folder" && (
        <label className="check">
          <input
            type="checkbox"
            checked={node.binding === "message_inbox"}
            onChange={(e) => {
              const { binding, children, ...rest } = node;
              onChange(e.target.checked ? { ...rest, binding: "message_inbox" } : { ...rest, children: children ?? [] });
            }}
          />
          Messages inbox (filled by the panel, no items of its own)
        </label>
      )}
      {node.type === "player" && (
        <label>
          <span className="field-label">Player task <span className="hint">gets {"{ cmd }"} and replies with what's playing</span></span>
          <input list="task-ids" value={node.player?.taskId ?? ""} onChange={(e) => set({ player: { ...node.player, taskId: e.target.value } })} />
        </label>
      )}
      {node.type === "level" && <LevelFields node={node} onChange={onChange} />}
      {node.type === "action" && (
        <label>
          <span className="field-label">Action</span>
          <select value={node.action} onChange={(e) => set({ action: e.target.value })}>
            {(catalog?.actions ?? []).map((a) => <option key={a.id} value={a.id}>{a.label}</option>)}
          </select>
        </label>
      )}
      {isKnobPage(node) && <KnobPageFields node={node} onChange={onChange} />}
      {canConfirm(node) && <ConfirmFields node={node} onChange={onChange} />}
      <label>
        <span className="field-label">In list navigation <span className="hint">a card stays a tile, two to a page (a player: its whole page)</span></span>
        <select
          value={node.listView ?? (node.type === "player" ? "card" : "row")}
          onChange={(e) => {
            const v = e.target.value as "row" | "card";
            const next = { ...node };
            if (v === (node.type === "player" ? "card" : "row")) delete next.listView;
            else next.listView = v;
            onChange(next);
          }}
        >
          <option value="row">Row{node.type === "player" ? "" : " (default)"}</option>
          <option value="card">Card{node.type === "player" ? " (default)" : ""}</option>
        </select>
      </label>
    </div>
  );
}

// Items that open a page the knob controls (panel menu.cpp KnobPage).
const KNOB_ACTIONS = ["volume", "phoneVolume", "screenDim", "screenOff", "switchSync", "screenBrightness"];
export const isKnobPage = (n: MenuNode) => n.type === "level" || (n.type === "action" && KNOB_ACTIONS.includes(n.action ?? ""));

// Two options, both on by default; a default is left out of the config.
function KnobPageFields({ node, onChange }: { node: MenuNode; onChange: (n: MenuNode) => void }) {
  const set = (key: "stayOpen" | "knobWakesScreen", on: boolean) => {
    const next = { ...node };
    if (on) delete next[key];
    else next[key] = false;
    onChange(next);
  };
  return (
    <>
      <h3>Knob page</h3>
      <label className="check">
        <input type="checkbox" checked={node.stayOpen !== false} onChange={(e) => set("stayOpen", e.target.checked)} />
        Stay open until closed (off: closes after 15 s idle)
      </label>
      <label className="check">
        <input type="checkbox" checked={node.knobWakesScreen === false} onChange={(e) => set("knobWakesScreen", !e.target.checked)} />
        Knob works with the screen off, without waking it
      </label>
    </>
  );
}

// A level item: the slider's task, range, knob step and unit.
function LevelFields({ node, onChange }: { node: MenuNode; onChange: (n: MenuNode) => void }) {
  const lv = node.level ?? { taskId: "" };
  const set = (patch: Partial<NonNullable<MenuNode["level"]>>) => {
    const next: Record<string, unknown> = { ...lv, ...patch };
    for (const k of Object.keys(next)) if (next[k] === undefined || next[k] === "") delete next[k];
    onChange({ ...node, level: next as NonNullable<MenuNode["level"]> });
  };
  const num = (v: string) => (v === "" ? undefined : Number(v));
  return (
    <>
      <h3>Level</h3>
      <label>
        <span className="field-label">Task <span className="hint">read without a level, set with one; replies with {"{ level }"}</span></span>
        <input list="task-ids" value={lv.taskId} onChange={(e) => set({ taskId: e.target.value })} />
      </label>
      <div className="row">
        <label>
          <span className="field-label">Min</span>
          <input type="number" min={0} max={1000} value={lv.min ?? ""} placeholder="0" onChange={(e) => set({ min: num(e.target.value) })} />
        </label>
        <label>
          <span className="field-label">Max</span>
          <input type="number" min={1} max={1000} value={lv.max ?? ""} placeholder="100" onChange={(e) => set({ max: num(e.target.value) })} />
        </label>
        <label>
          <span className="field-label">Knob step</span>
          <input type="number" min={1} max={100} value={lv.step ?? ""} placeholder="5" onChange={(e) => set({ step: num(e.target.value) })} />
        </label>
        <label>
          <span className="field-label">Unit</span>
          <input maxLength={4} value={lv.unit ?? ""} placeholder="%" onChange={(e) => set({ unit: e.target.value })} />
        </label>
      </div>
    </>
  );
}

// Items that run something can ask first. Folders and players can't.
export const canConfirm = (n: MenuNode) => n.type === "task" || n.type === "switch" || n.type === "action";

// "confirm" on any runnable item: off, or on with an optional question and button.
function ConfirmFields({ node, onChange }: { node: MenuNode; onChange: (n: MenuNode) => void }) {
  const c = node.confirm;
  const on = !!c;
  const obj = typeof c === "object" ? c : {};
  const setConfirm = (patch: { text?: string; yes?: string }) => {
    const next = { ...obj, ...patch };
    if (!next.text) delete next.text;
    if (!next.yes) delete next.yes;
    onChange({ ...node, confirm: Object.keys(next).length ? next : true });
  };
  return (
    <>
      <h3>Confirmation</h3>
      <label className="check">
        <input
          type="checkbox"
          checked={on}
          onChange={(e) => {
            const { confirm, ...rest } = node;
            onChange(e.target.checked ? { ...rest, confirm: true } : rest);
          }}
        />
        Ask before running (tile, knob and shortcut button)
      </label>
      {on && (
        <>
          <label>
            <span className="field-label">Question <span className="hint">a line break splits it on the panel</span></span>
            <textarea className="small-json" rows={2} maxLength={80} value={obj.text ?? ""} placeholder={`${node.label}?`} onChange={(e) => setConfirm({ text: e.target.value })} />
          </label>
          <label>
            <span className="field-label">Confirm button</span>
            <input value={obj.yes ?? ""} maxLength={12} placeholder="OK" onChange={(e) => setConfirm({ yes: e.target.value })} />
          </label>
        </>
      )}
    </>
  );
}

function IconPicker({ value, node, icons, onChange }: { value?: string; node: MenuNode; icons: Catalog["icons"]; onChange: (v?: string) => void }) {
  const [open, setOpen] = useState(false);
  // Menu tiles use the big icons; the small caption icons don't fit a tile.
  const usable = icons.filter((i) => (i.size ?? 64) >= 48);
  return (
    <div className="field">
      <span className="field-label">Icon</span>
      <button type="button" className="secondary icon-btn" onClick={() => setOpen(!open)}>
        {value ? <span className="tile-icon" style={{ maskImage: `url(${iconUrl(value)})`, WebkitMaskImage: `url(${iconUrl(value)})` }} /> : <NodeGlyph node={node} size={22} />}
        <span>{value ?? "Built-in symbol"}</span>
      </button>
      {open && (
        <div className="icon-grid">
          <button type="button" className={`icon-cell ${!value ? "sel" : ""}`} onClick={() => { onChange(undefined); setOpen(false); }} title="Built-in symbol (no artwork)">
            <NodeGlyph node={node} size={28} />
          </button>
          {usable.map((i) => (
            <button key={i.id} type="button" className={`icon-cell ${value === i.id ? "sel" : ""}`} title={i.id} onClick={() => { onChange(i.id); setOpen(false); }}>
              <span className="tile-icon" style={{ maskImage: `url(${i.url})`, WebkitMaskImage: `url(${i.url})` }} />
            </button>
          ))}
        </div>
      )}
    </div>
  );
}

function SceneSelect({ value, scenes, onChange, none = "None" }: { value?: string; scenes: string[]; onChange: (v?: string) => void; none?: string }) {
  const known = !value || scenes.includes(value);
  return (
    <select value={value ?? ""} onChange={(e) => onChange(e.target.value || undefined)}>
      <option value="">{none}</option>
      {!known && <option value={value}>{value} (not in Tuya)</option>}
      {scenes.map((s) => <option key={s} value={s}>{s}</option>)}
    </select>
  );
}

// Payload keys shown as their own fields; the rest are edited as JSON.
const KNOWN_KEYS = ["taskId", "tuyaScene"];

function ExtraPayload({ payload, onChange }: { payload: Record<string, unknown>; onChange: (p: Record<string, unknown>) => void }) {
  const rest = Object.fromEntries(Object.entries(payload).filter(([k]) => !KNOWN_KEYS.includes(k)));
  const [text, setText] = useState(JSON.stringify(rest, null, 2));
  const [err, setErr] = useState<string | null>(null);
  useEffect(() => setText(JSON.stringify(rest, null, 2)), [JSON.stringify(rest)]);
  return (
    <label>
      <span className="field-label">Extra payload <span className="hint">other fields sent to the Core, as JSON</span></span>
      <textarea
        className="small-json"
        spellCheck={false}
        value={text}
        onChange={(e) => {
          setText(e.target.value);
          try {
            const v = JSON.parse(e.target.value || "{}");
            if (typeof v !== "object" || Array.isArray(v) || v === null) throw new Error("must be an object");
            setErr(null);
            const keep = Object.fromEntries(Object.entries(payload).filter(([k]) => KNOWN_KEYS.includes(k)));
            onChange({ ...keep, ...v });
          } catch (x) {
            setErr((x as Error).message);
          }
        }}
      />
      {err && <span className="error small">{err}</span>}
    </label>
  );
}

function TaskFields({ node, scenes, onChange }: { node: MenuNode; scenes: string[]; onChange: (n: MenuNode) => void }) {
  const task = node.task ?? { payload: {} };
  const payload = task.payload ?? {};
  const setTask = (patch: Partial<NonNullable<MenuNode["task"]>>) => onChange({ ...node, task: { ...task, ...patch } });
  const setPayload = (patch: Record<string, unknown>) => {
    const p = { ...payload, ...patch };
    for (const k of Object.keys(p)) if (p[k] === undefined) delete p[k];
    setTask({ payload: p });
  };
  const sc = node.shortcut;
  const scMode = !sc ? "none" : typeof sc === "object" ? "toggle" : "run";
  const offScene = typeof sc === "object" ? (sc.off?.tuyaScene as string | undefined) : undefined;

  return (
    <>
      <h3>Task</h3>
      <label>
        <span className="field-label">Task ID <span className="hint">which Core handler runs it</span></span>
        <input list="task-ids" value={String(payload.taskId ?? "")} onChange={(e) => setPayload({ taskId: e.target.value || undefined })} />
      </label>
      <label>
        <span className="field-label">Tuya scene <span className="hint">run a Smart Life scene</span></span>
        <SceneSelect value={payload.tuyaScene as string | undefined} scenes={scenes} onChange={(v) => setPayload({ tuyaScene: v })} />
      </label>
      <ExtraPayload payload={payload} onChange={(p) => setTask({ payload: p })} />
      <label className="check">
        <input type="checkbox" checked={task.expectsResult ?? false} onChange={(e) => setTask({ expectsResult: e.target.checked })} />
        Wait for a reply (spinner, then ✓ or ✗ on the tile)
      </label>
      <h3>Shortcut button</h3>
      <label>
        <select
          value={scMode}
          onChange={(e) => {
            const m = e.target.value;
            const { shortcut, ...rest } = node;
            onChange(m === "none" ? rest : m === "run" ? { ...rest, shortcut: true } : { ...rest, shortcut: { off: { tuyaScene: offScene ?? "Turn Off" } } });
          }}
        >
          <option value="none">Not available to the button</option>
          <option value="run">Each press runs it</option>
          <option value="toggle">Press runs it, next press turns off</option>
        </select>
      </label>
      {scMode === "toggle" && (
        <label>
          <span className="field-label">"Off" scene</span>
          <SceneSelect value={offScene} scenes={scenes} none="Choose a scene…" onChange={(v) => onChange({ ...node, shortcut: { off: v ? { tuyaScene: v } : {} } })} />
        </label>
      )}
    </>
  );
}

function SwitchFields({ node, scenes, onChange }: { node: MenuNode; scenes: string[]; onChange: (n: MenuNode) => void }) {
  const sw = node.switch ?? { payload: {} };
  const setSw = (patch: Partial<NonNullable<MenuNode["switch"]>>) => onChange({ ...node, switch: { ...sw, ...patch } });
  return (
    <>
      <h3>Switch</h3>
      <label>
        <span className="field-label">Task ID</span>
        <input list="task-ids" value={String(sw.payload?.taskId ?? "")} onChange={(e) => setSw({ payload: { ...sw.payload, taskId: e.target.value } })} />
      </label>
      <label>
        <span className="field-label">Read state with <span className="hint">task whose reply says on or off; read on boot, wake and when its page opens</span></span>
        <input
          list="task-ids"
          placeholder={sw.on?.tuyaScene ? "From the On scene's lights" : "Not read"}
          value={String(sw.state?.taskId ?? "")}
          onChange={(e) => setSw({ state: e.target.value ? { ...sw.state, taskId: e.target.value } : undefined })}
        />
      </label>
      <label>
        <span className="field-label">"On" scene</span>
        <SceneSelect value={sw.on?.tuyaScene as string | undefined} scenes={scenes} onChange={(v) => setSw({ on: v ? { ...sw.on, tuyaScene: v } : undefined })} />
      </label>
      <label>
        <span className="field-label">"Off" scene</span>
        <SceneSelect value={sw.off?.tuyaScene as string | undefined} scenes={scenes} onChange={(v) => setSw({ off: v ? { ...sw.off, tuyaScene: v } : undefined })} />
      </label>
      <label className="check">
        <input type="checkbox" checked={sw.default ?? false} onChange={(e) => setSw({ default: e.target.checked })} />
        Starts on
      </label>
      <label className="check">
        <input type="checkbox" checked={sw.expectsResult ?? false} onChange={(e) => setSw({ expectsResult: e.target.checked })} />
        Wait for a reply (flips back if it fails)
      </label>
      <label className="check">
        <input
          type="checkbox"
          checked={node.shortcut === true}
          onChange={(e) => {
            const { shortcut, ...rest } = node;
            onChange(e.target.checked ? { ...rest, shortcut: true } : rest);
          }}
        />
        The shortcut button can toggle it
      </label>
    </>
  );
}
