// The config's dashboard as the panel shows it (dashboardScreen in the
// firmware's menu.cpp): each page in turn for its seconds, with sample data
// (the preview isn't connected to the weather or the devices). Positions
// follow the firmware's drawWeatherPage() so the layout reads the same.
import { useEffect, useState } from "react";
import type { DashboardPage, MenuNode } from "../lib/api";
import { L } from "./layout";
import { PHONE_QUERY, PlayerPage, readPref, useMediaQuery, writePref, ZOOM_KEY } from "./Preview";
import "./preview.css";

const GREY = "#9E9E9E", WARM = "#FFB74D", COOL = "#64B5F6", BLUE = "#2196F3";
const UV_COLOR = "#FF9800";  // sample UV 6.2: high

export const WEATHER_PAGES: Record<string, string> = {
  overview: "Overview (today + UV)",
  now: "Now",
  today: "Today",
  uv: "UV index",
  sun: "Sun",
  days: "3 days",
  alerts: "Alerts",
};

export function pageName(p: DashboardPage, menu: MenuNode[]): string {
  if (p.show === "weather") return `Weather: ${WEATHER_PAGES[p.page] ?? p.page}`;
  if (p.show === "device") return p.page === "device" ? "Device details: Device" : "Device details: Connection";
  return findItem(menu, p.item)?.label ?? `(missing item ${p.item})`;
}

export function findItem(nodes: MenuNode[], id: string): MenuNode | undefined {
  for (const n of nodes) {
    if (n.id === id) return n;
    const hit = n.children && findItem(n.children, id);
    if (hit) return hit;
  }
  return undefined;
}

const At = ({ x, y, size = 20, color = "#fff", children }: { x: number; y: number; size?: number; color?: string; children: React.ReactNode }) => (
  <span className="dash-text" style={{ left: x, top: y, fontSize: size, color }}>{children}</span>
);
const Deg = ({ v }: { v: number }) => <>{v}<sup className="deg">o</sup></>;

function Header({ title, i, n }: { title: string; i: number; n: number }) {
  return (
    <div className="hdr">
      <span className="hdr-title">{title}</span>
      {n > 1 && n <= 8 && (
        <span className="dots">
          {Array.from({ length: n }, (_, k) => <span key={k} className={k === i ? "on" : ""} />)}
        </span>
      )}
    </div>
  );
}

function WeatherBody({ page }: { page: string }) {
  switch (page) {
    case "overview":
      return (
        <>
          <At x={12} y={40} size={32}>⛅</At>
          <At x={64} y={30} size={48}><Deg v={24} /></At>
          <At x={12} y={92}>Partly cloudy</At>
          <At x={12} y={120}><span style={{ color: WARM }}><Deg v={28} /></span> <span style={{ color: GREY }}>/</span> <span style={{ color: COOL }}><Deg v={16} /></span></At>
          <At x={12} y={146} color={BLUE}>☂ 20% rain</At>
          <At x={186} y={36} color={GREY}>☀ UV now</At>
          <At x={186} y={56} size={48} color={UV_COLOR}>6.2</At>
          <At x={186} y={112} color={UV_COLOR}>High</At>
          <At x={186} y={140} color={GREY}>Max <span style={{ color: "#F44336" }}>8.5</span></At>
        </>
      );
    case "now":
      return (
        <>
          <At x={12} y={58} size={40}>⛅</At>
          <At x={70} y={48} size={48}><Deg v={24} /></At>
          <At x={12} y={112} size={28}>Partly cloudy</At>
          <At x={12} y={146} color={GREY}>Feels <Deg v={25} /></At>
          <At x={196} y={54} size={28} color={COOL}>💧 48%</At>
          <At x={196} y={92}>🌬 12 km/h</At>
        </>
      );
    case "today":
      return (
        <>
          <At x={12} y={60} color={GREY}>Max</At>
          <At x={12} y={82} size={48} color={WARM}><Deg v={28} /></At>
          <At x={112} y={60} color={GREY}>Min</At>
          <At x={112} y={82} size={48} color={COOL}><Deg v={16} /></At>
          <At x={210} y={60} color={GREY}>Rain</At>
          <At x={210} y={82} size={48} color={BLUE}>20<small style={{ fontSize: 28 }}>%</small></At>
        </>
      );
    case "uv":
      return (
        <>
          <At x={20} y={56} color={GREY}>☀ Now</At>
          <At x={20} y={74} size={48} color={UV_COLOR}>6.2</At>
          <At x={20} y={132} color={UV_COLOR}>High</At>
          <At x={172} y={56} color={GREY}>☀ Max today</At>
          <At x={172} y={74} size={48} color="#F44336">8.5</At>
          <At x={172} y={132} color="#F44336">Very high</At>
        </>
      );
    case "sun":
      return (
        <>
          <At x={20} y={56} color={GREY}>Sunrise</At>
          <At x={20} y={74} size={48} color={WARM}>06:12</At>
          <At x={172} y={56} color={GREY}>Sunset</At>
          <At x={172} y={74} size={48} color="#FF8A65">19:48</At>
          <At x={20} y={140} color={GREY}>Daylight <span style={{ color: "#FFC107" }}>13 h 36 min</span></At>
        </>
      );
    case "days":
      return (
        <>
          {[["Mon", 27, 15, 10], ["Tue", 29, 17, 0], ["Wed", 22, 14, 60]].map(([d, hi, lo, r], k) => (
            <span key={String(d)}>
              <At x={12} y={56 + k * 40} size={28}>{d}</At>
              <At x={150} y={56 + k * 40} size={28}><span style={{ color: WARM }}><Deg v={Number(hi)} /></span> <span style={{ color: GREY }}>/</span> <span style={{ color: COOL }}><Deg v={Number(lo)} /></span></At>
              <At x={266} y={60 + k * 40} color={BLUE}>{r}%</At>
            </span>
          ))}
        </>
      );
    default:
      return (
        <>
          <At x={16} y={66} size={28} color="#4CAF50">✓ No alerts</At>
          <At x={16} y={104} color={GREY}>for your area</At>
        </>
      );
  }
}

function DevicePage({ page }: { page: string }) {
  const rows = page === "device"
    ? [["Chip", "ESP32-C6, 8 MB"], ["Free RAM", "96 KB free"], ["Uptime", "2h 14m"], ["Battery", "none"], ["Firmware", "Nov 29 2026"]]
    : [["Wi-Fi", "Home"], ["IP", "192.168.0.158"], ["Signal", "-58 dBm"], ["MQTT", "192.168.0.70"], ["Core", "connected"]];
  return (
    <>
      {rows.map(([k, v], i) => (
        <span key={k}>
          <At x={12} y={54 + i * 23} size={14} color={GREY}>{k}</At>
          <At x={96} y={54 + i * 23} size={14} color={k === "MQTT" ? "#4CAF50" : "#fff"}>{v}</At>
        </span>
      ))}
    </>
  );
}

function LevelBody({ node }: { node: MenuNode }) {
  const lv = node.level ?? { taskId: "" };
  const v = Math.round(((lv.min ?? 0) + (lv.max ?? 100)) / 2);
  return (
    <>
      <div className="level-value">{v}{lv.unit ?? ""}</div>
      <input className="level-slider" type="range" min={lv.min ?? 0} max={lv.max ?? 100} value={v} disabled readOnly />
      <div className="level-hint">{lv.taskId || "no task"} · read every refresh</div>
    </>
  );
}

// Header hidden: the firmware drops the title bar and centres the content on
// the full height; here the content just moves up by half the header.
function PageView(props: { page: DashboardPage; menu: MenuNode[]; i: number; n: number; hideHeader: boolean }) {
  return (
    <div className={props.hideHeader ? "dash-noheader" : ""}>
      <PageBody {...props} />
    </div>
  );
}

function PageBody({ page, menu, i, n }: { page: DashboardPage; menu: MenuNode[]; i: number; n: number }) {
  if (page.show === "weather") {
    return (
      <div className="action-page dash-page">
        <Header title="Weather" i={i} n={n} />
        <WeatherBody page={page.page} />
      </div>
    );
  }
  if (page.show === "device") {
    return (
      <div className="action-page dash-page">
        <Header title={page.page === "device" ? "Device" : "Connection"} i={i} n={n} />
        <DevicePage page={page.page} />
      </div>
    );
  }
  const node = findItem(menu, page.item);
  if (!node) {
    return (
      <div className="action-page dash-page">
        <Header title="Dashboard" i={i} n={n} />
        <At x={16} y={80} color="#FFC107">No item "{page.item}"</At>
      </div>
    );
  }
  return (
    <div className="action-page dash-page">
      <Header title={node.label} i={i} n={n} />
      {node.type === "player" ? <PlayerPage node={node} selected={false} online onTap={() => {}} /> : <LevelBody node={node} />}
    </div>
  );
}

export function DashboardPreview({ pages, menu, current, onShow, hideHeader = false, autoRotate = true }: { pages: DashboardPage[]; menu: MenuNode[]; current: number; onShow: (i: number) => void; hideHeader?: boolean; autoRotate?: boolean }) {
  const phone = useMediaQuery(PHONE_QUERY);
  const [zoom, setZoomState] = useState<1 | 2>(() => (readPref(ZOOM_KEY) === "2" ? 2 : 1));
  const setZoom = (z: 1 | 2) => {
    setZoomState(z);
    writePref(ZOOM_KEY, String(z));
  };
  const scale = phone ? 1 : zoom;
  const [playing, setPlaying] = useState(true);
  const n = pages.length;
  const i = n ? Math.min(current, n - 1) : 0;

  // Rotate like the panel: each page for its seconds.
  useEffect(() => {
    if (!autoRotate || !playing || n < 2) return;
    const t = setTimeout(() => onShow((i + 1) % n), (pages[i]?.seconds ?? 15) * 1000);
    return () => clearTimeout(t);
  }, [autoRotate, playing, i, n, pages]);

  return (
    <div className="preview-wrap">
      <div className="preview-tools">
        {autoRotate ? (
          <button className="link small" onClick={() => setPlaying((p) => !p)} disabled={n < 2}>
            {playing ? "Pause" : "Play"}
          </button>
        ) : (
          <button className="link small" onClick={() => onShow((i + 1) % Math.max(n, 1))} disabled={n < 2} title="Like BOOT on the panel">
            Next page
          </button>
        )}
        <span className="muted small">{n ? `${i + 1} / ${n}${autoRotate ? ` · ${pages[i]?.seconds ?? 15} s` : " · manual"}` : "no pages"}</span>
        <span className="grow" />
        {!phone && (
          <span className="zoom" role="group" aria-label="Preview size">
            {([1, 2] as const).map((z) => (
              <button key={z} className={zoom === z ? "on" : ""} aria-pressed={zoom === z} onClick={() => setZoom(z)}>{z}×</button>
            ))}
          </span>
        )}
      </div>
      <div className="bezel" style={{ width: L.w * scale + 24, height: L.h * scale + 24 }}>
        <div className="screen" style={{ width: L.w, height: L.h, transform: `scale(${scale})`, cursor: "default" }}>
          {n ? <PageView page={pages[i]} menu={menu} i={i} n={n} hideHeader={hideHeader} /> : <div className="action-page"><div className="action-body"><p>No dashboard pages</p></div></div>}
        </div>
      </div>
      {n > 1 && (
        <nav className="preview-pages" aria-label="Dashboard pages">
          {pages.map((p, k) => (
            <button key={k} className={k === i ? "on" : ""} title={pageName(p, menu)} onClick={() => onShow(k)}>{k + 1}</button>
          ))}
        </nav>
      )}
      <p className="muted small">Sample data: the panel shows the real weather, player and readings.</p>
    </div>
  );
}
