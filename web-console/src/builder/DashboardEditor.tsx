// The config's dashboard: which pages a panel shows one after another (in
// dashboard mode, or from a "dashboard" menu item), how long each stays up,
// and how often their data is re-read. Item pages can only be players and
// levels from this config's menu.
import { useState } from "react";
import type { Dashboard, DashboardPage, MenuNode, PanelConfig } from "../lib/api";
import { Icon } from "../components/icons";
import { DashboardPreview, findItem, WEATHER_PAGES } from "../preview/DashboardPreview";

const DEFAULT_SECONDS = 15;

// Sets or drops an optional true/false; the default isn't stored (false,
// except autoRotate, which defaults to true).
function withFlag(d: Dashboard, key: "enabled" | "hideHeader" | "autoRotate", on: boolean): Dashboard {
  const next = { ...d };
  const def = key === "autoRotate";
  if (on === def) delete next[key];
  else next[key] = on;
  return next;
}

// A top-level menu item that opens the dashboard (the firmware's "dashboard" action).
function dashboardItem(menu: MenuNode[]): MenuNode {
  const taken = new Set<string>();
  const walk = (ns: MenuNode[]) => ns.forEach((n) => (taken.add(n.id), n.children && walk(n.children)));
  walk(menu);
  let id = "dashboard";
  for (let k = 2; taken.has(id); k++) id = `dashboard-${k}`;
  return { id, type: "action", label: "Dashboard", icon: "icon_dashboard", action: "dashboard" };
}

function items(nodes: MenuNode[], out: MenuNode[] = []): MenuNode[] {
  for (const n of nodes) {
    if (n.type === "player" || n.type === "level") out.push(n);
    if (n.children) items(n.children, out);
  }
  return out;
}

const keyOf = (p: DashboardPage) => (p.show === "item" ? `item:${p.item}` : `${p.show}:${p.page}`);
function fromKey(key: string, seconds?: number): DashboardPage {
  const [show, rest] = [key.slice(0, key.indexOf(":")), key.slice(key.indexOf(":") + 1)];
  if (show === "item") return { show: "item", item: rest, seconds };
  if (show === "device") return { show: "device", page: rest as "connection" | "device", seconds };
  return { show: "weather", page: rest as Extract<DashboardPage, { show: "weather" }>["page"], seconds };
}

// The config's "weather": how a panel shows weather alerts.
//   Off           "alerts": false (the Core doesn't send them)
//   Quiet         a badge in the header and the Weather screen's Alerts page
//   Full screen   also a popup for each new alert ("popup": true)
// Defaults (not stored): alerts on; full screen in dashboard mode, quiet otherwise.
type AlertMode = "off" | "quiet" | "popup";
function AlertsSetting({ config, onChange }: { config: PanelConfig; onChange: (c: PanelConfig, key?: string) => void }) {
  const dashMode = !!config.dashboard?.enabled;
  const w = config.weather ?? {};
  const mode: AlertMode = w.alerts === false ? "off" : (w.popup ?? dashMode) ? "popup" : "quiet";
  const pick = (m: AlertMode) => {
    const weather: { alerts?: boolean; popup?: boolean } = {};
    if (m === "off") weather.alerts = false;
    else if ((m === "popup") !== dashMode) weather.popup = m === "popup";
    const next = { ...config };
    if (Object.keys(weather).length) next.weather = weather;
    else delete next.weather;
    onChange(next);
  };
  return (
    <label className="dash-refresh" title="Quiet: a badge in the header and the Weather screen's Alerts page. Full screen: also a popup for each new alert, closed by any input.">
      Weather alerts
      <select value={mode} onChange={(e) => pick(e.target.value as AlertMode)}>
        <option value="off">Off</option>
        <option value="quiet">Quiet{dashMode ? "" : " (default)"}</option>
        <option value="popup">Full screen{dashMode ? " (default)" : ""}</option>
      </select>
    </label>
  );
}

export function DashboardEditor({ config, onChange }: { config: PanelConfig; onChange: (c: PanelConfig, key?: string) => void }) {
  const dash = config.dashboard;
  const [shown, setShown] = useState(0);
  const set = (d: Dashboard | undefined, key?: string) => {
    const next = { ...config };
    if (d) next.dashboard = d;
    else delete next.dashboard;
    onChange(next, key);
  };
  const players = items(config.menu);
  const hasDashboardItem = (function has(nodes: MenuNode[]): boolean {
    return nodes.some((n) => (n.type === "action" && n.action === "dashboard") || (n.children ? has(n.children) : false));
  })(config.menu);

  if (!dash) {
    return (
      <div className="dash-editor">
        <div className="empty-state">
          <Icon name="configs" size={32} />
          <p>This config has no dashboard.</p>
          <p className="muted small">
            A dashboard is a set of pages a panel shows one after another: the weather, the player, a level, device
            details. Turn on dashboard mode to make it what panels with this config show, or open it from a
            Dashboard item in the menu.
          </p>
          <button onClick={() => set({ refreshMinutes: 10, pages: [{ show: "weather", page: "overview", seconds: 20 }] })}>
            <Icon name="plus" size={16} /> Add a dashboard
          </button>
          <AlertsSetting config={config} onChange={onChange} />
        </div>
      </div>
    );
  }

  const pages = dash.pages;
  const setPages = (ps: DashboardPage[], key?: string) => set({ ...dash, pages: ps }, key);
  const update = (i: number, p: DashboardPage, key?: string) => setPages(pages.map((x, k) => (k === i ? p : x)), key);
  const move = (i: number, d: -1 | 1) => {
    const j = i + d;
    if (j < 0 || j >= pages.length) return;
    const ps = [...pages];
    [ps[i], ps[j]] = [ps[j], ps[i]];
    setPages(ps);
    setShown(j);
  };

  return (
    <div className="dash-editor">
      <div className="pane dash-pages">
        <label className="dash-mode-toggle">
          <input type="checkbox" checked={!!dash.enabled} onChange={(e) => set(withFlag(dash, "enabled", e.target.checked))} />
          <span>
            <strong>Dashboard mode</strong>
            <span className="muted small">
              {" "}Panels with this config show the dashboard instead of the menu: they boot into it and keep the screen
              on. Holding BOOT opens the menu; BOOT there, or 30 s without input, brings the dashboard back.
            </span>
          </span>
        </label>
        <div className="pane-title">Pages</div>
        <p className="muted small">
          Shown in this order, each for its seconds (or one at a time with Rotate automatically off). On the panel,
          BOOT shows the next page and holding it opens the menu; the knob and swipes step pages too. Data is re-read
          when a page comes up if it's older than the refresh time.
        </p>
        <ol className="dash-list">
          {pages.map((p, i) => {
            const missing = p.show === "item" && !findItem(config.menu, p.item);
            return (
              <li key={i} className={`dash-row ${shown === i ? "sel" : ""}`} onClick={() => setShown(i)}>
                <span className="dash-num">{i + 1}</span>
                <select
                  value={keyOf(p)}
                  onChange={(e) => update(i, fromKey(e.target.value, p.seconds))}
                  aria-label={`Page ${i + 1}`}
                  className={missing ? "invalid" : ""}
                >
                  <optgroup label="Weather">
                    {Object.entries(WEATHER_PAGES).map(([k, label]) => <option key={k} value={`weather:${k}`}>{label}</option>)}
                  </optgroup>
                  <optgroup label="Menu items">
                    {players.map((n) => <option key={n.id} value={`item:${n.id}`}>{n.label} ({n.type})</option>)}
                    {missing && <option value={keyOf(p)}>(missing: {(p as { item: string }).item})</option>}
                  </optgroup>
                  <optgroup label="Device details">
                    <option value="device:connection">Connection</option>
                    <option value="device:device">Device</option>
                  </optgroup>
                </select>
                <label className={`dash-secs ${dash.autoRotate === false ? "off" : ""}`} title={dash.autoRotate === false ? "Not used: rotation is manual" : "Seconds on screen"}>
                  <input
                    type="number"
                    min={3}
                    max={3600}
                    value={p.seconds ?? DEFAULT_SECONDS}
                    disabled={dash.autoRotate === false}
                    onChange={(e) => update(i, { ...p, seconds: Number(e.target.value) || DEFAULT_SECONDS }, `dash-secs:${i}`)}
                    aria-label={`Seconds for page ${i + 1}`}
                  />
                  s
                </label>
                <button className="secondary" title="Move up" disabled={i === 0} onClick={(e) => { e.stopPropagation(); move(i, -1); }}>↑</button>
                <button className="secondary" title="Move down" disabled={i === pages.length - 1} onClick={(e) => { e.stopPropagation(); move(i, 1); }}>↓</button>
                <button
                  className="icon-only danger"
                  title="Remove"
                  aria-label={`Remove page ${i + 1}`}
                  onClick={(e) => {
                    e.stopPropagation();
                    if (pages.length === 1) return set(undefined);
                    setPages(pages.filter((_, k) => k !== i));
                    setShown(Math.max(0, Math.min(shown, pages.length - 2)));
                  }}
                >
                  <Icon name="trash" size={16} />
                </button>
              </li>
            );
          })}
        </ol>
        <div className="row toolbar">
          <button
            disabled={pages.length >= 12}
            onClick={() => {
              setPages([...pages, { show: "weather", page: "uv", seconds: DEFAULT_SECONDS }]);
              setShown(pages.length);
            }}
          >
            <Icon name="plus" size={16} /> Add page
          </button>
        </div>
        <div className="dash-options">
          <label className="dash-refresh" title="Off: pages change only with BOOT, the knob or a swipe">
            <input
              type="checkbox"
              checked={dash.autoRotate !== false}
              onChange={(e) => set(withFlag(dash, "autoRotate", e.target.checked))}
            />
            Rotate automatically
          </label>
          <label className="dash-refresh" title="No title bar: each page uses the whole screen, centred">
            <input
              type="checkbox"
              checked={!!dash.hideHeader}
              onChange={(e) => set(withFlag(dash, "hideHeader", e.target.checked))}
            />
            Hide the header
          </label>
          <AlertsSetting config={config} onChange={onChange} />
          <label className="dash-refresh">
            Refresh every
            <input
              type="number"
              min={1}
              max={120}
              value={dash.refreshMinutes ?? 10}
              onChange={(e) => set({ ...dash, refreshMinutes: Number(e.target.value) || 10 }, "dash-refresh")}
            />
            min
          </label>
        </div>
        <p className="muted small">
          {hasDashboardItem ? (
            "The menu has a Dashboard item: touch and knob panels can open these pages from it."
          ) : (
            <>
              Without dashboard mode, a Dashboard item in the menu opens these pages on touch and knob panels.{" "}
              <button className="link small" onClick={() => onChange({ ...config, menu: [...config.menu, dashboardItem(config.menu)] })}>
                Add a Dashboard item to the menu
              </button>
            </>
          )}
        </p>
        <button className="link small danger-link" onClick={() => confirm("Remove this config's dashboard?") && set(undefined)}>
          Remove the dashboard
        </button>
      </div>
      <div className="pane preview-pane">
        <div className="pane-title">Preview</div>
        <DashboardPreview pages={pages} menu={config.menu} current={shown} onShow={setShown} hideHeader={!!dash.hideHeader} autoRotate={dash.autoRotate !== false} />
      </div>
    </div>
  );
}
