// Game controllers and remotes on the Core's machine (gamepads, Bluetooth
// remotes paired with the Pi, from here): which are known and connected, and what each control
// does. Actions are items from a config's menu (scenes and other tasks,
// switches, levels like brightness, the player), the same ones panels run.
// Pressing a control on the controller highlights its row here.
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useMemo, useState } from "react";
import {
  api,
  type ConfigEntry,
  type ConfigMeta,
  type Controller,
  type ControllerBinding,
  type ControllerOp,
  type ControllerTrigger,
  type ControllersResponse,
  type MenuNode,
} from "../lib/api";
import { useLive, type ControllerEvent } from "../lib/live";
import { ago, StatePill } from "../components/bits";
import { Icon, PageHead } from "../components/icons";
import { BluetoothPair } from "../components/BluetoothPair";

const CONTROL_LABELS: Record<string, string> = {
  cross: "✕ Cross",
  circle: "○ Circle",
  triangle: "△ Triangle",
  square: "□ Square",
  l1: "L1",
  l2: "L2",
  l3: "L3 (stick press)",
  r1: "R1",
  r2: "R2",
  r3: "R3",
  ps: "PS button",
  select: "Share / Select",
  start: "Options / Start",
  up: "D-pad ↑",
  down: "D-pad ↓",
  left: "D-pad ←",
  right: "D-pad →",
  "stick-up": "Stick ↑",
  "stick-down": "Stick ↓",
  "stick-left": "Stick ←",
  "stick-right": "Stick →",
  "rstick-up": "Right stick ↑",
  "rstick-down": "Right stick ↓",
  "rstick-left": "Right stick ←",
  "rstick-right": "Right stick →",
  "volume-up": "Volume + button",
  "volume-down": "Volume − button",
  enter: "Enter button",
  "play-pause": "Play/pause button",
  "next-song": "Next button",
  "previous-song": "Previous button",
  mute: "Mute button",
  camera: "Camera button",
  ok: "OK",
  back: "Back",
  home: "Home",
  menu: "Menu",
  power: "Power",
  sleep: "Sleep",
  search: "Search",
  voice: "Voice",
  info: "Info",
  tv: "TV",
  "channel-up": "Channel +",
  "channel-down": "Channel −",
  play: "Play",
  pause: "Pause",
  stop: "Stop",
  rewind: "Rewind",
  "fast-forward": "Fast-forward",
};
const controlLabel = (c: string) => CONTROL_LABELS[c] ?? (/^key-\d+$/.test(c) ? `Key ${c.slice(4)}` : c);
const STICK_LABELS: Record<string, string> = { "stick-up": "Left stick ↑", "stick-down": "Left stick ↓", "stick-left": "Left stick ←", "stick-right": "Left stick →" };
// With a right stick, "Stick" means the left one.
const labelIn = (c: string, controls: string[]) => (controls.includes("rstick-up") && STICK_LABELS[c]) || controlLabel(c);

const OP_LABELS: Record<ControllerOp, string> = {
  run: "run",
  toggle: "toggle",
  on: "on",
  off: "off",
  up: "up a step",
  down: "down a step",
  up_20: "up 20%",
  down_20: "down 20%",
  next: "next track",
  prev: "previous track",
  vol_up: "volume up",
  vol_down: "volume down",
};
const opLabel = (type: string, op: ControllerOp) => (type === "player" && op === "toggle" ? "play / pause" : OP_LABELS[op]);

function mappable(nodes: MenuNode[], ops: Record<string, ControllerOp[]>, path: string[] = [], out: { node: MenuNode; where: string }[] = []) {
  for (const n of nodes) {
    if (ops[n.type]) out.push({ node: n, where: path.join(" › ") });
    if (n.children) mappable(n.children, ops, [...path, n.label], out);
  }
  return out;
}

export function ControllersPage() {
  const q = useQuery({ queryKey: ["controllers"], queryFn: () => api<ControllersResponse>("/controllers"), refetchInterval: 10000 });
  const configs = useQuery({ queryKey: ["configs"], queryFn: () => api<ConfigMeta[]>("/configs") });
  const live = useLive();
  const qc = useQueryClient();
  const [pressed, setPressed] = useState<Record<string, Set<string>>>({});
  const [last, setLast] = useState<Record<string, ControllerEvent & { kind: "action" }>>({});

  useEffect(
    () =>
      live.onController((e) => {
        if (e.kind === "input" && e.connected !== undefined) {
          void qc.invalidateQueries({ queryKey: ["controllers"] });
          return;
        }
        if (e.kind === "input" && e.control) {
          setPressed((all) => {
            const s = new Set(all[e.id] ?? []);
            if (e.down) s.add(e.control!);
            else s.delete(e.control!);
            return { ...all, [e.id]: s };
          });
        } else if (e.kind === "action") {
          setLast((all) => ({ ...all, [e.id]: e }));
        }
      }),
    [live, qc]
  );

  const list = q.data?.controllers ?? [];
  const connected = list.filter((c) => c.connected).length;
  const disabled = list.filter((c) => c.enabled === false).length;
  return (
    <section>
      <PageHead
        title="Controllers"
        sub={q.data ? `${list.length} known · ${connected} connected${disabled ? ` · ${disabled} disabled` : ""}` : undefined}
      />
      {q.error && <p className="error">{String(q.error.message)}</p>}
      {/* Open from the start while there's nothing paired yet. */}
      {q.data && <BluetoothPair open={list.length === 0} />}
      <div className="ctl-list">
        {list.map((c) => (
          <ControllerCard
            key={c.id}
            c={c}
            ops={q.data!.ops}
            configs={configs.data ?? []}
            pressed={pressed[c.id] ?? new Set()}
            last={last[c.id]}
          />
        ))}
      </div>
    </section>
  );
}

// A control's name, renamable in place ("Netflix" instead of "Key 393"):
// click to edit, Enter or leaving the field saves, Esc cancels, empty goes
// back to the built-in name, which a custom name shows underneath.
function ControlName({ name, builtIn, onRename }: { name?: string; builtIn: string; onRename: (name: string) => void }) {
  const [editing, setEditing] = useState(false);
  const [value, setValue] = useState("");
  if (editing) {
    const finish = (save: boolean) => {
      setEditing(false);
      if (save && value.trim() !== (name ?? "")) onRename(value.trim());
    };
    return (
      <input
        className="ctl-name-input"
        autoFocus
        value={value}
        maxLength={24}
        placeholder={builtIn}
        aria-label={`Name for ${builtIn}`}
        onChange={(e) => setValue(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === "Enter") finish(true);
          if (e.key === "Escape") finish(false);
        }}
        onBlur={() => finish(true)}
      />
    );
  }
  return (
    <button
      type="button"
      className="ctl-name"
      title="Rename this control"
      onClick={() => {
        setValue(name ?? "");
        setEditing(true);
      }}
    >
      <span>{name || builtIn}</span>
      {name && <span className="muted small">{builtIn}</span>}
      <Icon name="edit" size={13} />
    </button>
  );
}

function ControllerCard({
  c,
  ops,
  configs,
  pressed,
  last,
}: {
  c: Controller;
  ops: Record<string, ControllerOp[]>;
  configs: ConfigMeta[];
  pressed: Set<string>;
  last?: ControllerEvent & { kind: "action" };
}) {
  const qc = useQueryClient();
  const config = useQuery({
    queryKey: ["config", c.configId],
    queryFn: () => api<ConfigEntry>(`/configs/${c.configId}`),
    enabled: !!c.configId,
  });
  const save = useMutation({
    mutationFn: (patch: Partial<Pick<Controller, "alias" | "configId" | "bindings" | "labels" | "enabled">>) =>
      api<Controller>(`/controllers/${c.id}`, { method: "PATCH", body: JSON.stringify(patch) }),
    onSuccess: () => qc.invalidateQueries({ queryKey: ["controllers"] }),
  });
  const forget = useMutation({
    mutationFn: () => api(`/controllers/${c.id}`, { method: "DELETE" }),
    onSuccess: () => qc.invalidateQueries({ queryKey: ["controllers"] }),
  });
  const [testing, setTesting] = useState<string | null>(null);
  const [testResult, setTestResult] = useState<string>("");
  const [alias, setAlias] = useState(c.alias);
  useEffect(() => setAlias(c.alias), [c.alias]);

  const items = useMemo(() => mappable(config.data?.config.menu ?? [], ops), [config.data, ops]);
  const typeOf = (id: string) => items.find((i) => i.node.id === id)?.node.type;
  const binding = (control: string, trigger: ControllerTrigger) =>
    c.bindings.find((b) => b.control === control && b.trigger === trigger);
  const setBinding = (control: string, trigger: ControllerTrigger, value: string) => {
    const rest = c.bindings.filter((b) => !(b.control === control && b.trigger === trigger));
    const [item, op] = value ? [value.slice(0, value.lastIndexOf(":")), value.slice(value.lastIndexOf(":") + 1)] : ["", ""];
    const next: ControllerBinding[] = item ? [...rest, { control, trigger, item, op: op as ControllerOp }] : rest;
    save.mutate({ bindings: next });
  };
  const test = async (b: ControllerBinding) => {
    const key = `${b.control}:${b.trigger}`;
    setTesting(key);
    setTestResult("");
    try {
      const r = await api<{ status: string; message?: string }>(`/controllers/${c.id}/test`, {
        method: "POST",
        body: JSON.stringify({ item: b.item, op: b.op }),
      });
      setTestResult(`${r.status === "ok" ? "✓" : "✕"} ${r.message ?? r.status}`);
    } catch (err) {
      setTestResult(`✕ ${(err as Error).message}`);
    } finally {
      setTesting(null);
    }
  };

  const picker = (control: string, trigger: ControllerTrigger) => {
    const b = binding(control, trigger);
    const value = b ? `${b.item}:${b.op}` : "";
    const missing = b && !typeOf(b.item);
    return (
      <span className="ctl-pick">
        <select
          value={value}
          onChange={(e) => setBinding(control, trigger, e.target.value)}
          disabled={!c.configId}
          aria-label={`${controlLabel(control)}: ${trigger}`}
          className={missing ? "invalid" : ""}
        >
          <option value="">—</option>
          {missing && <option value={value}>(missing: {b!.item})</option>}
          {items.map(({ node, where }) => (
            <optgroup key={node.id} label={where ? `${node.label} (${where})` : node.label}>
              {ops[node.type].map((op) => (
                <option key={op} value={`${node.id}:${op}`}>
                  {node.label}: {opLabel(node.type, op)}
                </option>
              ))}
            </optgroup>
          ))}
        </select>
        {b && (
          <button
            className="secondary small"
            title="Run it now"
            disabled={testing !== null}
            onClick={() => void test(b)}
          >
            {testing === `${control}:${trigger}` ? "…" : "Test"}
          </button>
        )}
      </span>
    );
  };

  return (
    <article className={`card ctl-card ${c.enabled === false ? "disabled" : ""}`}>
      <div className="card-head">
        <Icon name="gamepad" />
        <form
          className="ctl-alias"
          onSubmit={(e) => {
            e.preventDefault();
            save.mutate({ alias });
          }}
        >
          <input
            value={alias}
            placeholder={c.name}
            maxLength={40}
            onChange={(e) => setAlias(e.target.value)}
            onBlur={() => alias !== c.alias && save.mutate({ alias })}
            aria-label="Controller name"
          />
        </form>
        <StatePill state={c.connected ? "online" : "offline"} />
        <button
          type="button"
          role="switch"
          aria-checked={c.enabled !== false}
          className={`switch ${c.enabled !== false ? "on" : ""}`}
          title={c.enabled !== false ? "Enabled: its controls run their actions. Click to disable" : "Disabled: its controls do nothing. Click to enable"}
          onClick={() => save.mutate({ enabled: c.enabled === false })}
          disabled={save.isPending}
        >
          <span className="switch-knob" />
          <span className="switch-label">{c.enabled !== false ? "Enabled" : "Disabled"}</span>
        </button>
      </div>
      <p className="muted small">
        {c.name}
        {c.address && <> · <span className="mono">{c.address}</span></>}
        {!c.connected && c.lastSeen && <> · last seen {ago(c.lastSeen)}</>}
        {!c.connected && <> · {c.kind === "remote" ? "press a button to connect" : "press its PS button to connect"}</>}
      </p>
      <label className="ctl-config">
        Actions from
        <select value={c.configId} onChange={(e) => save.mutate({ configId: e.target.value })}>
          <option value="">Pick a config…</option>
          {configs.map((cf) => (
            <option key={cf.id} value={cf.id}>{cf.name}</option>
          ))}
        </select>
        <span className="muted small">its menu's scenes, switches, levels and player</span>
      </label>
      {save.error && <p className="error small">{String(save.error.message)}</p>}
      {c.controls.length === 0 && (
        <p className="muted small">{c.connected ? "Press each of its buttons: they show up here to map." : "Connect it and press each of its buttons: they show up here to map."}</p>
      )}
      {c.controls.length > 0 && <table className="ctl-table">
        <thead>
          <tr>
            <th>Control</th>
            <th>Press</th>
            <th>Hold</th>
            <th title="Two presses in quick succession">Double</th>
          </tr>
        </thead>
        <tbody>
          {c.controls.map((control) => (
            <tr key={control} className={pressed.has(control) ? "down" : ""}>
              <th scope="row">
                <span className="ctl-dot" />
                <ControlName
                  name={c.labels?.[control]}
                  builtIn={labelIn(control, c.controls)}
                  onRename={(name) => save.mutate({ labels: { ...(c.labels ?? {}), [control]: name } })}
                />
              </th>
              <td data-label="Press">{picker(control, "press")}</td>
              <td data-label="Hold">{picker(control, "hold")}</td>
              <td data-label="Double">{picker(control, "double")}</td>
            </tr>
          ))}
        </tbody>
      </table>}
      <p className="muted small ctl-status">
        {c.enabled === false && !testResult
          ? "Disabled: its controls run nothing (presses still show here, to name and map them)."
          : testResult ||
          (last
            ? `${c.labels?.[last.control] || controlLabel(last.control)} ${last.trigger}: ${last.status === "ok" ? "✓" : "✕"} ${last.message || last.op}`
            : c.connected
              ? "Press a control: its row lights up."
              : "Hold: 0.6 s. Double: two presses within 0.35 s (a button with a Double action runs its Press that much later). A held level sweeps its range in about 4 s.")}
      </p>
      {!c.connected && (
        <button className="link small danger-link" onClick={() => confirm(`Forget ${c.alias || c.name} and its actions?`) && forget.mutate()}>
          Forget this controller
        </button>
      )}
    </article>
  );
}
