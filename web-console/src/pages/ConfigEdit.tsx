// Config editor: the visual builder (menu tree, item properties, live
// device preview) and a raw JSON tab, both editing the same config. Checked
// against the Core's schema as you edit; errors jump to their item.
import { useEffect, useMemo, useRef, useState } from "react";
import { Link, useParams } from "react-router-dom";
import { Icon } from "../components/icons";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { api, type Catalog, type ConfigEntry, type Device, type MenuNode, type PanelConfig } from "../lib/api";
import { Tree } from "../builder/Tree";
import { Properties } from "../builder/Properties";
import { Preview } from "../preview/Preview";
import { DashboardEditor } from "../builder/DashboardEditor";

// What a panel can open at boot: folders, players, levels, and the weather
// and dashboard actions (the firmware's config_store checks the same).
function startViewChoices(nodes: MenuNode[], prefix = ""): { id: string; path: string }[] {
  const out: { id: string; path: string }[] = [];
  for (const n of nodes) {
    const path = prefix ? `${prefix} / ${n.label}` : n.label;
    const ok = n.type === "folder" || n.type === "player" || n.type === "level" ||
      (n.type === "action" && (n.action === "weather" || n.action === "dashboard"));
    if (ok) out.push({ id: n.id, path });
    if (n.type === "folder" && n.children) out.push(...startViewChoices(n.children, path));
  }
  return out;
}
import {
  copyForPaste, getNode, indentNode, insertionPoint, insertNode, moveNode, newNode, outdentNode, pathFromPointer, removeNode,
  treePaths, uniqueId, updateNode, type Path,
} from "../builder/menuTree";
import { copyText, keyLabel, useShortcuts } from "../lib/shortcuts";

// The item clipboard (⌘C / ⌘X / ⌘V), shared by every config in this tab,
// so items can be copied from one config into another.
const CLIP_KEY = "nodrige.itemClipboard";
function readClip(): MenuNode | null {
  try {
    const t = sessionStorage.getItem(CLIP_KEY);
    return t ? (JSON.parse(t) as MenuNode) : null;
  } catch {
    return null;
  }
}
function writeClip(n: MenuNode) {
  try {
    sessionStorage.setItem(CLIP_KEY, JSON.stringify(n));
  } catch {}
  void copyText(JSON.stringify(n, null, 2));  // also as JSON, for pasting elsewhere
}
const HISTORY = 100;

export function ConfigEditPage() {
  const { id = "" } = useParams();
  const qc = useQueryClient();
  const entry = useQuery({ queryKey: ["config", id], queryFn: () => api<ConfigEntry>(`/configs/${id}`) });
  const devices = useQuery({ queryKey: ["devices"], queryFn: () => api<Device[]>("/devices") });
  const catalog = useQuery({ queryKey: ["catalog"], queryFn: () => api<Catalog>("/catalog"), staleTime: 60_000 });

  const [name, setName] = useState("");
  const [description, setDescription] = useState("");
  const [config, setConfig] = useState<PanelConfig>({ menu: [] });
  const [saved, setSaved] = useState("");          // JSON of the last saved state, for "unsaved changes"
  const [tab, setTab] = useState<"builder" | "dashboard" | "json">("builder");
  const [jsonText, setJsonText] = useState("");
  const [jsonError, setJsonError] = useState<string | null>(null);
  const [errors, setErrors] = useState<string[]>([]);
  const [selected, setSelected] = useState<Path | null>(null);
  const [addType, setAddType] = useState<MenuNode["type"]>("task");
  const [target, setTarget] = useState("");

  // Undo history of the config (menu edits, property edits, JSON edits).
  // Typing in one field is one step: edits with the same key within a
  // second are merged.
  const past = useRef<PanelConfig[]>([]);
  const future = useRef<PanelConfig[]>([]);
  const lastEdit = useRef({ key: "", at: 0 });
  const [, bump] = useState(0);
  const commit = (next: PanelConfig, key = "") => {
    const now = Date.now();
    const merge = key !== "" && key === lastEdit.current.key && now - lastEdit.current.at < 1000;
    if (!merge) {
      past.current = [...past.current, config].slice(-HISTORY);
      future.current = [];
    }
    lastEdit.current = { key, at: now };
    setConfig(next);
  };
  const [flash, setFlash] = useState("");
  useEffect(() => {
    if (!flash) return;
    const t = setTimeout(() => setFlash(""), 1800);
    return () => clearTimeout(t);
  }, [flash]);

  useEffect(() => {
    if (!entry.data) return;
    setName(entry.data.name);
    setDescription(entry.data.description);
    setConfig(entry.data.config);
    // A dashboard-mode config opens on what the panel shows: its dashboard.
    if (entry.data.config.dashboard?.enabled) setTab("dashboard");
    past.current = [];
    future.current = [];
    setSaved(JSON.stringify({ n: entry.data.name, d: entry.data.description, c: entry.data.config }));
    setErrors(entry.data.errors);
  }, [entry.data]);

  // JSON tab mirrors the config while you're on it.
  useEffect(() => {
    if (tab === "json") setJsonText(JSON.stringify(config, null, 2));
  }, [tab]);

  // Validate on every change (debounced).
  useEffect(() => {
    const t = setTimeout(async () => {
      const r = await api<{ errors: string[] }>("/configs/validate", { method: "POST", body: JSON.stringify({ config }) });
      setErrors(r.errors);
    }, 350);
    return () => clearTimeout(t);
  }, [config]);

  const dirty = saved !== JSON.stringify({ n: name, d: description, c: config });
  const menu = config.menu;
  const setMenu = (m: MenuNode[], key = "") => commit({ ...config, menu: m }, key);
  const node = selected ? getNode(menu, selected) : undefined;

  const errorPaths = useMemo(() => {
    const s = new Set<string>();
    for (const e of errors) {
      const p = pathFromPointer(e.split(":")[0]);
      if (p) s.add(p.join("."));
    }
    return s;
  }, [errors]);

  const save = useMutation({
    mutationFn: () => api<ConfigEntry>(`/configs/${id}`, { method: "PUT", body: JSON.stringify({ name, description, config }) }),
    onSuccess: (e) => {
      qc.setQueryData(["config", id], e);
      qc.invalidateQueries({ queryKey: ["configs"] });
    },
  });
  const send = useMutation({
    mutationFn: async () => {
      if (dirty) await save.mutateAsync();
      return api<{ configVersion: number; libraryVersion: number }>(`/configs/${id}/send`, { method: "POST", body: JSON.stringify({ deviceId: target }) });
    },
    onSuccess: () => qc.invalidateQueries({ queryKey: ["devices"] }),
  });

  // --- Tree actions ---
  const add = () => {
    const n = newNode(menu, addType);
    // Inside the selected folder, else after the selection, else at the end.
    const at = insertionPoint(menu, selected);
    setMenu(insertNode(menu, at, n));
    setSelected(at);
  };
  const copy = () => {
    if (!node) return;
    writeClip(node);
    setFlash(`Copied "${node.label || node.id}"`);
  };
  const paste = () => {
    const clip = readClip();
    if (!clip) return setFlash("Nothing copied yet");
    const n = copyForPaste(menu, clip);
    const at = insertionPoint(menu, selected);
    setMenu(insertNode(menu, at, n));
    setSelected(at);
    setFlash(`Pasted "${n.label || n.id}"`);
  };
  const duplicate = () => {
    if (!selected || !node) return;
    const n = copyForPaste(menu, node);
    const at = [...selected.slice(0, -1), selected[selected.length - 1] + 1];
    setMenu(insertNode(menu, at, n));
    setSelected(at);
  };
  const cut = () => {
    if (!selected || !node) return;
    writeClip(node);
    setMenu(removeNode(menu, selected));
    setSelected(null);
    setFlash(`Cut "${node.label || node.id}"`);
  };
  const undoRedo = (from: typeof past, to: typeof past) => {
    const prev = from.current.at(-1);
    if (!prev) return;
    from.current = from.current.slice(0, -1);
    to.current = [...to.current, config].slice(-HISTORY);
    lastEdit.current = { key: "", at: 0 };
    setConfig(prev);
    if (selected && !getNode(prev.menu, selected)) setSelected(null);
    bump((x) => x + 1);
  };
  const selectStep = (delta: number) => {
    const paths = treePaths(menu);
    if (!paths.length) return;
    const i = selected ? paths.findIndex((p) => p.join(".") === selected.join(".")) : delta > 0 ? -1 : paths.length;
    setSelected(paths[Math.max(0, Math.min(paths.length - 1, i + delta))]);
  };
  const editSelected = () => {
    const input = document.querySelector<HTMLInputElement>(".props-pane input, .props-pane select");
    input?.focus();
    if (input instanceof HTMLInputElement) input.select();
  };
  const act = (fn: (m: MenuNode[], p: Path) => [MenuNode[], Path]) => {
    if (!selected) return;
    const [m, p] = fn(menu, selected);
    setMenu(m);
    setSelected(p);
  };
  const del = () => {
    if (!selected || !node) return;
    if (node.type === "folder" && (node.children?.length ?? 0) > 0 && !confirm(`Delete "${node.label}" and its ${node.children!.length} items?`)) return;
    setMenu(removeNode(menu, selected));
    setSelected(null);
  };

  const builder = tab === "builder";
  const canSave = !jsonError && !save.isPending && dirty;
  useShortcuts("Config editor", [
    { keys: ["arrowdown", "j"], label: "Select the next item", run: () => selectStep(1), when: builder },
    { keys: ["arrowup", "k"], label: "Select the previous item", run: () => selectStep(-1), when: builder },
    { keys: "enter", label: "Edit the selected item", run: editSelected, when: builder && !!node },
    {
      keys: "escape",
      label: "Stop editing / clear the selection",
      inInput: true,
      when: builder,
      run: (e) => {
        if (e.target instanceof HTMLElement && e.target.closest(".props-pane")) e.target.blur();
        else setSelected(null);
      },
    },
    { keys: "n", label: "Add an item (of the type picked)", run: add, when: builder },
    { keys: "mod+c", label: "Copy the item", run: copy, when: builder && !!node },
    { keys: "mod+x", label: "Cut the item", run: cut, when: builder && !!node },
    { keys: "mod+v", label: "Paste (into a selected folder, else after)", run: paste, when: builder },
    { keys: "mod+d", label: "Duplicate the item", run: duplicate, when: builder && !!node },
    { keys: ["delete", "backspace"], label: "Delete the item", run: del, when: builder && !!node },
    { keys: "alt+arrowup", label: "Move up", run: () => act((m, p) => moveNode(m, p, -1)), when: builder && !!node },
    { keys: "alt+arrowdown", label: "Move down", run: () => act((m, p) => moveNode(m, p, 1)), when: builder && !!node },
    { keys: "alt+arrowright", label: "Into the folder above", run: () => act(indentNode), when: builder && !!node },
    { keys: "alt+arrowleft", label: "Out of its folder", run: () => act(outdentNode), when: builder && (selected?.length ?? 0) > 1 },
    { keys: "mod+z", label: "Undo", run: () => undoRedo(past, future), when: tab !== "json" },
    { keys: ["mod+shift+z", "mod+y"], label: "Redo", run: () => undoRedo(future, past), when: tab !== "json" },
    { keys: "mod+s", label: "Save", run: () => canSave && save.mutate(), inInput: true },
  ]);

  if (entry.isLoading) return <p className="muted">Loading…</p>;
  if (entry.error) return <p className="error">{String(entry.error)}</p>;
  const valid = errors.length === 0 && !jsonError;

  return (
    <section className="editor">
      <Link to="/configs" className="back-link"><Icon name="chevronLeft" size={16} /> Configs</Link>
      <div className="editor-top">
        <input className="title-input" value={name} onChange={(e) => setName(e.target.value)} aria-label="Config name" />
        <span className="badge">v{entry.data?.version}</span>
        {dirty && <span className="badge outdated">unsaved</span>}
        <span className="grow" />
        <div className="tabs" role="tablist">
          {config.dashboard?.enabled ? (
            <>
              <button className={tab === "dashboard" ? "on" : ""} onClick={() => setTab("dashboard")}>Dashboard</button>
              <button className={tab === "builder" ? "on" : ""} onClick={() => setTab("builder")} title="The menu BOOT opens">Menu</button>
            </>
          ) : (
            <>
              <button className={tab === "builder" ? "on" : ""} onClick={() => setTab("builder")}>Builder</button>
              <button className={tab === "dashboard" ? "on" : ""} onClick={() => setTab("dashboard")}>
                Dashboard{config.dashboard ? ` (${config.dashboard.pages.length})` : ""}
              </button>
            </>
          )}
          <button className={tab === "json" ? "on" : ""} onClick={() => setTab("json")}>JSON</button>
        </div>
      </div>
      <input className="desc-input" value={description} placeholder="Description" onChange={(e) => setDescription(e.target.value)} />

      {tab === "builder" ? (
        <div className="builder">
          <div className="pane tree-pane">
            <div className="pane-title">Menu</div>
            <div className="row toolbar">
              <select value={addType} onChange={(e) => setAddType(e.target.value as MenuNode["type"])} aria-label="Item type">
                <option value="task">Task</option>
                <option value="switch">Switch</option>
                <option value="folder">Folder</option>
                <option value="action">Action</option>
                <option value="player">Player (whole page)</option>
                <option value="level">Level (slider page)</option>
              </select>
              <button onClick={add}><Icon name="plus" size={16} /> Add</button>
            </div>
            <Tree menu={menu} selected={selected} errorPaths={errorPaths} onSelect={setSelected} />
            <div className="row toolbar">
              <button className="secondary" disabled={!selected} title="Move up" onClick={() => act((m, p) => moveNode(m, p, -1))}>↑</button>
              <button className="secondary" disabled={!selected} title="Move down" onClick={() => act((m, p) => moveNode(m, p, 1))}>↓</button>
              <button className="secondary" disabled={!selected} title="Into the folder above" onClick={() => act(indentNode)}>→</button>
              <button className="secondary" disabled={!selected || selected.length < 2} title="Out of its folder" onClick={() => act(outdentNode)}>←</button>
              <button className="secondary" disabled={!selected} title={`Duplicate (${keyLabel("mod+d")})`} onClick={duplicate}><Icon name="copy" size={16} /></button>
              <span className="grow" />
              <button className="icon-only danger" disabled={!selected} onClick={del} title="Delete" aria-label="Delete"><Icon name="trash" /></button>
            </div>
            <p className="tree-flash small muted" aria-live="polite">{flash || "\u00a0"}</p>
            <label className="dash-refresh" title="How panels show each menu level. A panel's Settings > Navigation can override it.">
              Navigation
              <select
                value={config.navigation ?? "tiles"}
                onChange={(e) => {
                  const next = { ...config };
                  if (e.target.value === "list") next.navigation = "list";
                  else delete next.navigation;
                  commit(next, "");
                }}
              >
                <option value="tiles">Tiles, two per page</option>
                <option value="list">List</option>
              </select>
            </label>
            <label className="dash-refresh" title="Opened at boot, outside dashboard mode; back goes to the menu. A panel's Settings > Start view can override it.">
              Start view
              <select
                value={config.startView ?? ""}
                onChange={(e) => {
                  const next = { ...config };
                  if (e.target.value) next.startView = e.target.value;
                  else delete next.startView;
                  commit(next, "");
                }}
              >
                <option value="">Menu</option>
                {startViewChoices(config.menu).map((c) => (
                  <option key={c.id} value={c.id}>{c.path}</option>
                ))}
              </select>
            </label>
          </div>

          <div className="pane props-pane">
            <div className="pane-title">{node ? "Item" : "Properties"}</div>
            {node ? (
              <Properties
                key={selected!.join(".")}
                node={node}
                catalog={catalog.data}
                onChange={(n) => setMenu(updateNode(menu, selected!, () => n), `props:${selected!.join(".")}`)}
                uniqueId={(base) => uniqueId(menu, base, node.id)}
              />
            ) : (
              <p className="muted">Select an item in the tree or on the preview, or add one.</p>
            )}
          </div>

          <div className="pane preview-pane">
            <div className="pane-title">Preview</div>
            <Preview menu={menu} selected={selected} onSelect={setSelected} />
          </div>
        </div>
      ) : tab === "dashboard" ? (
        <DashboardEditor config={config} onChange={(c, key) => commit(c, key ?? "")} />
      ) : (
        <div className="form">
          <textarea
            spellCheck={false}
            value={jsonText}
            onChange={(e) => {
              setJsonText(e.target.value);
              try {
                const c = JSON.parse(e.target.value);
                setJsonError(null);
                commit(c, "json");
              } catch (x) {
                setJsonError((x as Error).message);
              }
            }}
          />
        </div>
      )}

      <div className={`status-bar ${valid ? "ok" : "error"}`}>
        {jsonError ? (
          `JSON: ${jsonError}`
        ) : errors.length ? (
          <ul>
            {errors.map((e) => {
              const p = pathFromPointer(e.split(":")[0]);
              return (
                <li key={e}>
                  {p ? (
                    <button className="link err-link" onClick={() => { setTab("builder"); setSelected(p); }}>{e}</button>
                  ) : e.startsWith("/dashboard") ? (
                    <button className="link err-link" onClick={() => setTab("dashboard")}>{e}</button>
                  ) : (
                    e
                  )}
                </li>
              );
            })}
          </ul>
        ) : (
          "No problems found"
        )}
      </div>

      <div className="action-bar">
        <button className="secondary" onClick={() => save.mutate()} disabled={!!jsonError || save.isPending || !dirty}>
          {save.isPending ? "Saving…" : "Save"}
        </button>
        {save.isSuccess && !dirty && <span className="ok small">Saved as v{save.data.version}</span>}
        <span className="grow" />
        <select value={target} onChange={(e) => setTarget(e.target.value)} aria-label="Device to send to">
          <option value="">Send to…</option>
          {devices.data?.map((d) => <option key={d.id} value={d.id}>{d.name}</option>)}
        </select>
        <button onClick={() => send.mutate()} disabled={!target || !valid || send.isPending}>
          <Icon name="send" size={16} /> {send.isPending ? "Sending…" : dirty ? "Save & send" : "Send"}
        </button>
        {(send.isSuccess || send.error) && (
          <p className={`small bar-note ${send.error ? "error" : "ok"}`}>
            {send.error ? String(send.error.message) : `Sent v${send.data!.libraryVersion} (delivery #${send.data!.configVersion}).`}
          </p>
        )}
      </div>
    </section>
  );
}
