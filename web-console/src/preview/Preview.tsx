// A clickable stand-in for the panel's menu (menu.cpp showLevel/drawGrid):
// two tiles per page, header with page dots, folders, switch tiles with a
// toggle, task tiles with the reply badge. Drag sideways to swipe pages;
// swipe right on a folder's first page (or tap the header) to go back.
import { useEffect, useMemo, useRef, useState } from "react";
import type { MenuNode } from "../lib/api";
import { iconUrl } from "../lib/api";
import { cellH, cellW, L } from "./layout";
import { Glyph, NodeGlyph } from "./symbols";
import "./preview.css";
import type { Path } from "../builder/menuTree";

type Badge = "busy" | "ok";

export const PHONE_QUERY = "(max-width: 760px)";
export const ZOOM_KEY = "nodrige.previewZoom";

// Per-browser preferences; storage can be unavailable (private windows).
export function readPref(key: string): string | null {
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
}
export function writePref(key: string, value: string) {
  try {
    localStorage.setItem(key, value);
  } catch {}
}

export function useMediaQuery(query: string) {
  const [match, setMatch] = useState(() => window.matchMedia(query).matches);
  useEffect(() => {
    const mq = window.matchMedia(query);
    const on = () => setMatch(mq.matches);
    on();
    mq.addEventListener("change", on);
    return () => mq.removeEventListener("change", on);
  }, [query]);
  return match;
}

export function Preview({
  menu,
  selected,
  onSelect,
}: {
  menu: MenuNode[];
  selected: Path | null;
  onSelect?: (p: Path) => void;
}) {
  // Fixed sizes, no fitting to the pane (that made a resize loop, since the
  // pane is sized by the preview): 1x by default, 2x with the zoom control
  // (remembered on this browser). Phones always get 1x: 2x doesn't fit.
  const phone = useMediaQuery(PHONE_QUERY);
  const [zoom, setZoomState] = useState<1 | 2>(() => (readPref(ZOOM_KEY) === "2" ? 2 : 1));
  const setZoom = (z: 1 | 2) => {
    setZoomState(z);
    writePref(ZOOM_KEY, String(z));
  };
  const scale = phone ? 1 : zoom;
  const [folder, setFolder] = useState<Path>([]);  // path of the open folder ([] = home)
  const [page, setPage] = useState(0);
  const [online, setOnline] = useState(true);
  const [switches, setSwitches] = useState<Record<string, boolean>>({});
  const [badges, setBadges] = useState<Record<string, Badge>>({});
  const [activeScene, setActiveScene] = useState<string | null>(null);
  const [actionPage, setActionPage] = useState<MenuNode | null>(null);
  const [asking, setAsking] = useState<{ node: MenuNode; run: () => void } | null>(null);
  const [anim, setAnim] = useState<"" | "left" | "right">("");
  // Drag offset of the page strip, in screen pixels; `settling` animates it.
  const [dragDx, setDragDx] = useState(0);
  const [settling, setSettling] = useState(false);
  const drag = useRef<{ x: number; dx: number; moved: boolean } | null>(null);
  const swiped = useRef(false);  // swallow the click that ends a drag
  const ownSelect = useRef<string | null>(null);  // selection made by tapping here

  // The open folder's items (fall back to home if the tree changed under us).
  const level = useMemo(() => {
    let nodes = menu;
    for (const i of folder) {
      const n = nodes[i];
      if (!n || n.type !== "folder") return { nodes: menu, title: "", valid: false };
      nodes = n.children ?? [];
    }
    return { nodes, title: folder.length ? nodeAt(menu, folder)?.label ?? "" : "", valid: true };
  }, [menu, folder]);
  useEffect(() => {
    if (!level.valid) setFolder([]);
  }, [level.valid]);

  // Two items a page, except a player, which has a page of its own (as on the panel).
  const spans = useMemo(() => pageSpans(level.nodes), [level.nodes]);
  const pages = spans.length;
  useEffect(() => {
    if (page >= pages) setPage(pages - 1);
  }, [pages, page]);

  // Follow the builder's selection: open its folder, turn to its page.
  useEffect(() => {
    if (!selected) return;
    if (ownSelect.current === selected.join(".")) return;  // tapped here: the tap already navigated
    ownSelect.current = null;
    const parent = selected.slice(0, -1);
    const idx = selected[selected.length - 1];
    setActionPage(null);
    setFolder(parent);
    const sibs = (parent.length ? nodeAt(menu, parent)?.children : menu) ?? [];
    setPage(pageOf(pageSpans(sibs), idx));
  }, [selected?.join(".")]);

  const slide = (dir: "left" | "right", fn: () => void) => {
    setAnim(dir);
    fn();
    setTimeout(() => setAnim(""), 220);
  };
  const goBack = () => {
    if (actionPage) return setActionPage(null);
    if (!folder.length) return;
    const idx = folder[folder.length - 1];
    slide("right", () => {
      const parent = folder.slice(0, -1);
      setFolder(parent);
      setPage(pageOf(pageSpans((parent.length ? nodeAt(menu, parent)?.children : menu) ?? []), idx));
    });
  };
  // Page buttons under the preview: straight to page `p` of this level,
  // closing any action page or confirmation first.
  const goToPage = (p: number) => {
    setActionPage(null);
    setAsking(null);
    if (p === page) return;
    slide(p > page ? "left" : "right", () => setPage(p));
  };
  const pageTitle = (p: number) => {
    const sp = spans[p];
    return sp ? level.nodes.slice(sp.start, sp.start + sp.count).map((n) => n.label).join(" · ") : "";
  };

  // Pages wrap like the firmware's; a folder's first page has the way back
  // on its left instead of the last page.
  const hasPrev = pages > 1 && !(page === 0 && folder.length > 0);
  const hasNext = pages > 1;
  const SWIPE_MIN = 40;  // screen px, about LVGL's gesture threshold
  const settle = (to: number, then?: () => void) => {
    setSettling(true);
    setDragDx(to);
    setTimeout(() => {
      setSettling(false);
      then?.();
      setDragDx(0);
    }, 200);
  };
  const release = (dx: number) => {
    if (actionPage) return dx > SWIPE_MIN && setActionPage(null);
    if (dx < -SWIPE_MIN && hasNext) settle(-L.w, () => setPage((p) => (p + 1) % pages));
    else if (dx > SWIPE_MIN && hasPrev) settle(L.w, () => setPage((p) => (p + pages - 1) % pages));
    else if (dx > SWIPE_MIN && folder.length) settle(0, goBack);
    else settle(0);
  };
  const onDown = (e: React.PointerEvent) => {
    if (settling) return;
    drag.current = { x: e.clientX, dx: 0, moved: false };
  };
  const onMove = (e: React.PointerEvent) => {
    const d = drag.current;
    if (!d) return;
    d.dx = (e.clientX - d.x) / scale;
    if (Math.abs(d.dx) > 5) d.moved = true;
    if (!d.moved || actionPage) return;
    // Rubber band where there's no page to pull in.
    const free = d.dx < 0 ? hasNext : hasPrev;
    setDragDx(free ? d.dx : d.dx / 3);
  };
  const onUp = () => {
    const d = drag.current;
    drag.current = null;
    if (!d) return;
    if (d.moved) {
      swiped.current = true;
      setTimeout(() => (swiped.current = false), 0);
      release(d.dx);
    }
  };

  const tap = (n: MenuNode, idx: number) => {
    const path = [...folder, idx];
    ownSelect.current = path.join(".");
    onSelect?.(path);
    if (n.type === "folder" && !n.binding) {
      slide("left", () => {
        setFolder(path);
        setPage(0);
      });
    } else if (n.confirm && (n.type === "switch" || n.type === "task" || n.type === "action")) {
      // Like the panel: ask first, run on the confirm button.
      setAsking({ node: n, run: () => run(n) });
    } else {
      run(n);
    }
  };
  const run = (n: MenuNode) => {
    if (n.type === "switch") {
      if (!online) return flash(n.id, "busy", 0);
      setSwitches((s) => ({ ...s, [n.id]: !(s[n.id] ?? n.switch?.default ?? false) }));
    } else if (n.type === "task") {
      if (!online) return;
      flash(n.id, "busy", 600);
      const scene = n.task?.payload?.tuyaScene as string | undefined;
      if (scene) setTimeout(() => setActiveScene(scene.toLowerCase()), 600);
    } else if (n.type === "action" || n.type === "level") {
      setActionPage(n);
    }
  };
  const flash = (id: string, _b: Badge, busyMs: number) => {
    setBadges((b) => ({ ...b, [id]: "busy" }));
    setTimeout(() => setBadges((b) => ({ ...b, [id]: "ok" })), busyMs);
    setTimeout(() => setBadges((b) => {
      const { [id]: _, ...rest } = b;
      return rest;
    }), busyMs + 2000);
  };

  const selKey = selected?.join(".");
  const slots = [
    ...(hasPrev ? [{ off: -1, p: (page + pages - 1) % pages }] : []),
    { off: 0, p: page },
    ...(hasNext ? [{ off: 1, p: (page + 1) % pages }] : []),
  ];
  const renderPage = (p: number) => {
    const sp = spans[p] ?? { start: 0, count: 0 };
    const first = level.nodes[sp.start];
    if (sp.count === 1 && first?.type === "player") {
      const path = [...folder, sp.start].join(".");
      return <PlayerPage key={path} node={first} selected={selKey === path} online={online} onTap={() => !swiped.current && tap(first, sp.start)} />;
    }
    return level.nodes.slice(sp.start, sp.start + sp.count).map((n, c) => {
      const idx = sp.start + c;
      const path = [...folder, idx].join(".");
      return (
        <Tile
          key={path}
          node={n}
          left={c * (L.w / 2) + L.cellMargin}
          selected={selKey === path}
          online={online}
          on={switches[n.id] ?? n.switch?.default ?? false}
          badge={badges[n.id]}
          sceneActive={!!activeScene && String(n.task?.payload?.tuyaScene ?? "").toLowerCase() === activeScene}
          onTap={() => !swiped.current && tap(n, idx)}
        />
      );
    });
  };

  return (
    <div className="preview-wrap">
      <div className="preview-tools">
        <label className="check small">
          <input type="checkbox" checked={online} onChange={(e) => setOnline(e.target.checked)} /> Online
        </label>
        <span className="grow" />
        {!phone && (
          <span className="zoom" role="group" aria-label="Preview size">
            {([1, 2] as const).map((z) => (
              <button key={z} className={zoom === z ? "on" : ""} aria-pressed={zoom === z} onClick={() => setZoom(z)} title={z === 1 ? "Actual size" : "Magnify"}>
                {z}×
              </button>
            ))}
          </span>
        )}
        <button className="link small" onClick={() => { setFolder([]); setPage(0); setActionPage(null); setAsking(null); setSwitches({}); setActiveScene(null); }}>Reset</button>
      </div>
      <div className="bezel" style={{ width: L.w * scale + 24, height: L.h * scale + 24 }}>
        <div
          className="screen"
          style={{ width: L.w, height: L.h, transform: `scale(${scale})` }}
          onPointerCancel={() => { drag.current = null; settle(0); }}
          onPointerDown={onDown}
          onPointerMove={onMove}
          onPointerUp={onUp}
          onPointerLeave={onUp}
        >
          {asking ? (
            <ConfirmScreen
              node={asking.node}
              onCancel={() => setAsking(null)}
              onYes={() => {
                const go = asking.run;
                setAsking(null);
                go();
              }}
            />
          ) : actionPage ? (
            <ActionPage node={actionPage} onBack={() => setActionPage(null)} />
          ) : (
            <>
              <div className="hdr" onClick={() => (folder.length ? goBack() : undefined)}>
                {folder.length ? (
                  <span className="hdr-title"><Glyph name="left" size={16} stroke={3} />&nbsp;&nbsp;{level.title}</span>
                ) : (
                  <span className="hdr-status" style={{ color: online ? L.green : "#FFC107" }}>
                    <Glyph name={online ? "wifi" : "warning"} size={16} stroke={2.6} />&nbsp;&nbsp;{online ? "Online" : "No server"}
                  </span>
                )}
                {pages > 1 && (
                  <span className="dots">
                    {Array.from({ length: pages }, (_, i) => <span key={i} className={i === page ? "on" : ""} />)}
                  </span>
                )}
              </div>
              <div className={`cells ${anim}`}>
                <div
                  className="strip"
                  style={{ transform: `translateX(${dragDx}px)`, transition: settling ? "transform .2s ease-out" : "none" }}
                >
                  {slots.map(({ off, p }) => (
                    <div key={off} className="page" style={{ left: off * L.w, width: L.w, height: L.h }}>
                      {renderPage(p)}
                    </div>
                  ))}
                </div>
                {level.nodes.length === 0 && <div className="empty">{folder.length ? "(empty)" : "No menu items"}</div>}
              </div>
            </>
          )}
        </div>
      </div>
      {pages > 1 && (
        <nav className="preview-pages" aria-label="Preview pages">
          <button onClick={() => goToPage((page + pages - 1) % pages)} aria-label="Previous page" title="Previous page">
            <Glyph name="left" size={14} stroke={2.6} />
          </button>
          {Array.from({ length: pages }, (_, i) => (
            <button key={i} className={i === page && !actionPage && !asking ? "on" : ""} aria-current={i === page ? "page" : undefined} onClick={() => goToPage(i)} title={pageTitle(i)}>
              {i + 1}
            </button>
          ))}
          <button onClick={() => goToPage((page + 1) % pages)} aria-label="Next page" title="Next page">
            <span className="flip"><Glyph name="left" size={14} stroke={2.6} /></span>
          </button>
        </nav>
      )}
      <p className="muted small">Drag sideways to swipe · tap tiles · tap the header to go back</p>
    </div>
  );
}

function nodeAt(menu: MenuNode[], path: Path): MenuNode | undefined {
  let nodes = menu;
  let n: MenuNode | undefined;
  for (const i of path) {
    n = nodes[i];
    nodes = n?.children ?? [];
  }
  return n;
}

function Mask({ id, size, color, scale = 1 }: { id: string; size: number; color: string; scale?: number }) {
  const url = `url(${iconUrl(id)})`;
  return (
    <span
      className="mask"
      style={{ width: size, height: size, backgroundColor: color, maskImage: url, WebkitMaskImage: url, transform: scale !== 1 ? `scale(${scale})` : undefined }}
    />
  );
}

function Tile(props: {
  node: MenuNode;
  left: number;
  selected: boolean;
  online: boolean;
  on: boolean;
  badge?: Badge;
  sceneActive: boolean;
  onTap: () => void;
}) {
  const { node: n, left, selected, online, on, badge, sceneActive, onTap } = props;
  const isSwitch = n.type === "switch";
  const dimmed = (n.type === "task" || n.type === "switch") && !online;
  const iconColor = dimmed ? L.greyDim : !isSwitch ? "#fff" : on ? L.amber : L.greyOff;
  const big = n.label.length <= L.bigLabelMaxChars;
  const labelTop = isSwitch ? L.switchLabelTop : L.iconTop + L.icon + L.labelGap;

  return (
    <div
      className={`cell ${selected ? "selected" : ""}`}
      style={{ left, top: L.headerH, width: cellW, height: cellH, background: sceneActive ? L.activeSceneBg : L.cellBg }}
      onClick={onTap}
    >
      <div className="cell-icon" style={{ top: isSwitch ? 0 : L.iconTop }}>
        {n.icon ? (
          <Mask id={n.icon} size={L.icon} color={iconColor} scale={isSwitch ? 0.75 : 1} />
        ) : (
          <span style={{ display: "inline-block", marginTop: isSwitch ? 4 : 6 }}>
            <NodeGlyph node={n} size={48} color={iconColor} />
          </span>
        )}
      </div>
      <div
        className={`cell-label ${big ? "big" : "small"} ${isSwitch ? "one-line" : ""}`}
        style={{ top: labelTop, color: dimmed ? L.greyDim : "#fff" }}
      >
        {n.label}
      </div>
      {isSwitch && (
        <span className={`toggle ${on ? "on" : ""} ${dimmed ? "disabled" : ""}`} style={{ bottom: L.toggleBottom, width: L.toggleW, height: L.toggleH }}>
          <span />
        </span>
      )}
      {badge && <span className={`badge-dot ${badge}`}>{badge === "ok" ? "✓" : ""}</span>}
    </div>
  );
}

export function pageSpans(nodes: MenuNode[]) {
  const out: { start: number; count: number }[] = [];
  for (let i = 0; i < nodes.length; ) {
    const c = nodes[i].type !== "player" && i + 1 < nodes.length && nodes[i + 1].type !== "player" ? 2 : 1;
    out.push({ start: i, count: c });
    i += c;
  }
  return out.length ? out : [{ start: 0, count: 0 }];
}

export function pageOf(spans: { start: number; count: number }[], idx: number) {
  const p = spans.findIndex((s) => idx < s.start + s.count);
  return p < 0 ? 0 : p;
}

// A player page, as drawn by the panel (drawPlayer in menu.cpp), with sample
// content: the preview isn't connected to the player.
export function PlayerPage({ node, selected, online, onTap }: { node: MenuNode; selected: boolean; online: boolean; onTap: () => void }) {
  const fg = online ? "#fff" : L.greyDim;
  const btns: [string, number, boolean][] = [["⏮", 84, false], ["▶", 104, true], ["⏭", 84, false]];
  return (
    <div className={`player ${selected ? "selected" : ""}`} onClick={onTap} title={`${node.label}: ${node.player?.taskId ?? "no task"}`}>
      <div className="pl-song" style={{ color: fg }}>Song title</div>
      <div className="pl-by">Artist  -  Device</div>
      <div className="pl-time">1:12</div>
      <div className="pl-bar"><span style={{ width: "35%" }} /></div>
      <div className="pl-total">3:24</div>
      <div className="pl-btns">
        {btns.map(([t, w, main]) => (
          <span key={t} className={main ? "main" : ""} style={{ width: w, color: fg }}>{t}</span>
        ))}
      </div>
    </div>
  );
}

// The panel's confirm screen: amber warning, the question, Cancel / yes.
function ConfirmScreen({ node, onCancel, onYes }: { node: MenuNode; onCancel: () => void; onYes: () => void }) {
  const c = typeof node.confirm === "object" ? node.confirm : {};
  return (
    <div className="confirm-screen">
      <div className="cf-body">
        <Glyph name="warning" size={34} stroke={2.4} />
        <p>{c.text || `${node.label}?`}</p>
      </div>
      <div className="cf-btns">
        <button onClick={onCancel}>Cancel</button>
        <button className="yes" onClick={onYes}>{c.yes || "OK"}</button>
      </div>
    </div>
  );
}

// A level item's page, as the panel draws it (levelScreen in menu.cpp): the
// value in large type over a full-width slider. The preview isn't connected
// to the task, so it starts mid-range and only moves locally.
function LevelPage({ node, onBack }: { node: MenuNode; onBack: () => void }) {
  const lv = node.level ?? { taskId: "" };
  const min = lv.min ?? 0, max = lv.max ?? 100;
  const [v, setV] = useState(Math.round((min + max) / 2));
  return (
    <div className="action-page">
      <div className="hdr">
        <button className="back" onClick={onBack}><Glyph name="left" size={18} stroke={3} /></button>
        <span className="hdr-title" style={{ marginLeft: 8 }}>{node.label}</span>
      </div>
      <div className="level-value">{v}{lv.unit ?? ""}</div>
      <input className="level-slider" type="range" min={min} max={max} step={1} value={v} onChange={(e) => setV(Number(e.target.value))} onPointerDown={(e) => e.stopPropagation()} />
      <div className="level-hint">{lv.taskId || "no task"} · knob ±{lv.step ?? 5}</div>
    </div>
  );
}

function ActionPage({ node, onBack }: { node: MenuNode; onBack: () => void }) {
  if (node.type === "level") return <LevelPage node={node} onBack={onBack} />;
  const what: Record<string, string> = {
    volume: "Volume slider (phone / computer)",
    phoneVolume: "Volume slider",
    weather: "Weather cards",
    dashboard: "The dashboard pages (Dashboard tab)",
    screenBrightness: "Screen brightness slider",
    navigation: "Switches tiles / list in place",
    startView: "Picks the item opened at boot",
    screenDim: "Screen dimming slider",
    screenOff: "Screen off slider",
    switchSync: "Switch sync slider",
    shortcut: "Shortcut button picker",
    showAbout: "About notice",
    reprovision: "Reset confirmation",
    restoreDefaultConfig: "Restore confirmation",
  };
  return (
    <div className="action-page">
      <div className="hdr">
        <button className="back" onClick={onBack}><Glyph name="left" size={18} stroke={3} /></button>
        <span className="hdr-title" style={{ marginLeft: 8 }}>{node.label}</span>
      </div>
      <div className="action-body">
        <p>{what[node.action ?? ""] ?? node.action}</p>
        <p className="muted">Shown on the panel; not simulated here.</p>
      </div>
    </div>
  );
}
