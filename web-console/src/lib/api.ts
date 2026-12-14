// Core HTTP API. The token is the Core's bearer token (DEV_BEARER_TOKEN in
// the Core's .env for now), kept in this browser's localStorage.

const TOKEN_KEY = "nodrige.token";

export function getToken(): string {
  try {
    return localStorage.getItem(TOKEN_KEY) ?? "";
  } catch {
    return "";
  }
}

export function setToken(token: string) {
  try {
    if (token) localStorage.setItem(TOKEN_KEY, token);
    else localStorage.removeItem(TOKEN_KEY);
  } catch {
    /* private mode: token lasts for this page only */
  }
}

export class ApiError extends Error {
  constructor(public status: number, message: string, public body?: unknown) {
    super(message);
  }
}

export async function api<T>(path: string, init: RequestInit = {}): Promise<T> {
  const res = await fetch(path, {
    ...init,
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${getToken()}`,
      ...(init.headers ?? {}),
    },
  });
  if (res.status === 204) return undefined as T;
  // A revoked or expired sign-in (a removed passkey, a changed token): back to
  // the sign-in screen (main.tsx listens).
  if (res.status === 401 && getToken()) window.dispatchEvent(new Event("nodrige:signed-out"));
  const body = await res.json().catch(() => undefined);
  if (!res.ok) throw new ApiError(res.status, (body as { error?: string })?.error ?? res.statusText, body);
  return body as T;
}

// --- Types shared with the Core ---

export type Telemetry = {
  up: number;              // seconds
  cpu?: number;            // %
  heap: { free: number; min: number; size: number; largest: number };  // bytes
  mhz?: number;
  rssi?: number;           // dBm
  batt?: number;           // mV (absent: no battery)
  temp?: number;           // chip, C
  tasks?: number;
  screen?: string;
  at: string;
};

export interface DeviceStatus {
  state: "online" | "offline";
  ip?: string;
  fw?: string;
  configVersion?: number;
  at?: string;
}

export interface Device {
  id: string;
  name: string;
  firstSeen: string;
  lastSeen?: string;
  status?: DeviceStatus;
  configVersion?: number;
  lastConfigResult?: { status: string; configVersion: number; errors: string[]; at: string };
  // libraryVersion: the library entry's version this delivery carried.
  sentConfig?: { libraryId: string; libraryVersion?: number; configVersion: number; at: string };
  telemetry?: Telemetry;   // latest the Core has seen
  brightness?: number;     // screen brightness when awake, 5-100 % (default 100)
}

// Provisioning gateways (ble-gateway-agent): MQTT clients that pair new
// panels over Bluetooth for the Core. Listed apart from devices.
export interface GatewayStatus extends DeviceStatus {
  kind?: "gateway";
  version?: string;
  session?: string;   // provisioning session in progress
}
export interface ProvisioningResult {
  sessionId: string;
  outcome: "success" | "failed";
  deviceId?: string;
  reason?: string;
  at: string;
}
export interface Gateway {
  id: string;
  name: string;
  firstSeen: string;
  lastSeen?: string;
  status?: GatewayStatus;
  provisioning?: ProvisioningResult[];   // newest first
}

// Watches (the Zepp OS app, nodrige/watch-app): the app's settings page in
// the Zepp phone app asks to pair; the console approves the request.
export interface Watch {
  id: string;
  name: string;
  configId: string;
  createdAt: string;
  paired: boolean;
  pairedAt: string | null;
  lastSeen: string | null;
}

export interface WatchRequest {
  id: string;
  check: string;       // 4-digit number the phone shows too
  from: string;        // the phone's address on the network
  createdAt: string;
  expiresAt: string;
}

// GET /watches/requests: listening is when the console stops waiting for a
// watch ("Add a watch"), or null when it isn't waiting.
export interface WatchRequests {
  listening: string | null;
  requests: WatchRequest[];
}

export interface ConfigMeta {
  id: string;
  name: string;
  description: string;
  version: number;  // library edit counter (not the device's configVersion)
  updatedAt: string;
  items: number;
}

export interface MenuNode {
  id: string;
  type: "task" | "switch" | "folder" | "action" | "player" | "level";
  label: string;
  icon?: string;
  action?: string;
  binding?: string;
  children?: MenuNode[];
  task?: { payload: Record<string, unknown>; qos?: number; expectsResult?: boolean; params?: unknown[] };
  switch?: {
    payload: Record<string, unknown>;
    on?: Record<string, unknown>;
    off?: Record<string, unknown>;
    qos?: number;
    expectsResult?: boolean;
    default?: boolean;
    state?: { taskId: string } & Record<string, unknown>;
  };
  player?: { taskId: string; qos?: number };
  /** With list navigation: a "card" stays a tile; default "row" ("card" for players). */
  listView?: "row" | "card";
  /** A slider page bound to a Core task: sent without `level` to read, with `level` to set. */
  level?: { taskId: string; min?: number; max?: number; step?: number; unit?: string; qos?: number };
  /** Knob pages (level items, volume, timeout settings): stay open until closed (default true). */
  stayOpen?: boolean;
  /** Knob pages: a knob turn wakes a dimmed or off screen (default true). */
  knobWakesScreen?: boolean;
  shortcut?: boolean | { off?: Record<string, unknown> };
  /** Ask on the panel before running: true asks "<label>?"; text/yes set the question and button. */
  confirm?: boolean | { text?: string; yes?: string };
}

// Dashboard pages, shown one after another in dashboard mode (or from a
// "dashboard" action): weather pages, a player or level item, device details.
export type DashboardPage =
  | { show: "weather"; page: "overview" | "now" | "today" | "uv" | "sun" | "days" | "alerts"; seconds?: number }
  | { show: "item"; item: string; seconds?: number }
  | { show: "device"; page: "connection" | "device"; seconds?: number };
export interface Dashboard {
  enabled?: boolean;        // dashboard mode: panels boot into it (else menu items open it)
  refreshMinutes?: number;
  hideHeader?: boolean;     // no title bar: pages use the whole screen
  autoRotate?: boolean;     // default true; false: pages change by BOOT / knob / swipe only
  pages: DashboardPage[];
}

export interface PanelConfig {
  configVersion?: number;
  mqtt?: Record<string, unknown>;
  menu: MenuNode[];
  dashboard?: Dashboard;
  // alerts: default true; false turns them off. popup: full screen for a new
  // alert; default true in dashboard mode, else false.
  weather?: { alerts?: boolean; popup?: boolean };
  navigation?: "tiles" | "list";  // every menu level as a list (default tiles)
  // The item opened at boot outside dashboard mode (a folder, player, level,
  // or the weather / dashboard action); none = the menu.
  startView?: string;
}

export interface ConfigEntry {
  id: string;
  name: string;
  description: string;
  version: number;
  updatedAt: string;
  config: PanelConfig;
  errors: string[];
}

export interface Catalog {
  icons: { id: string; size: number; url: string }[];
  actions: { id: string; label: string }[];
  scenes: string[];
  tasks: string[];
  defaultConfig: PanelConfig | null;
}

export const iconUrl = (id: string) => `/catalog/icons/${id}.png`;

// --- Game controllers on the Core's machine (core-server-poc/src/controllers) ---
export type ControllerOp = "run" | "toggle" | "on" | "off" | "up" | "down" | "up_20" | "down_20" | "next" | "prev" | "vol_up" | "vol_down";
export type ControllerTrigger = "press" | "hold" | "double";
export interface ControllerBinding {
  control: string;
  trigger: ControllerTrigger;
  item: string;
  op: ControllerOp;
}
export interface Controller {
  id: string;
  name: string;
  alias: string;
  connected: boolean;
  address: string;
  lastSeen: string | null;
  configId: string;
  bindings: ControllerBinding[];
  controls: string[];
  /** The controller's own names for its controls ("Netflix" for key-393). */
  labels: Record<string, string>;
  /** Off: its controls run no actions (they still show here, to name and map). */
  enabled: boolean;
  /** "remote": a Bluetooth button remote (camera shutter), whose buttons are learned as they're pressed. */
  kind: "gamepad" | "remote";
}
export interface ControllersResponse {
  controllers: Controller[];
  ops: Record<string, ControllerOp[]>;
}

// System messages (the panels' Messages inbox) and the Pi's Wi-Fi watchdog.
export interface SystemMessage {
  id: number;
  at: string;
  source: string;
  level: "info" | "warning";
  title: string;
  text: string;
}
export interface WifiEvent {
  ts: number;
  kind: "down" | "up" | "reconnect" | "reload" | "recovered" | string;
  why?: string;
  downFor?: number;
  after?: number;
}
export interface WifiCounts { down: number; reconnect: number; reload: number; downSeconds: number }
export interface WifiStatus {
  installed: boolean;
  stats: {
    since: number; at: number; verdict: string; checks: number; down: number; pingFail: number;
    probeOk: number; probeFail: number; probeUnclear: number; probeSkip: number; arp: number; backoff: number;
  } | null;
  counts: { day: WifiCounts; week: WifiCounts; month: WifiCounts };
  firstEvent: number | null;
  events: WifiEvent[];
}
