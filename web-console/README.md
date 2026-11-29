# web-console

A web console for the nodrige Core: devices with live status and health,
a library of panel configs with a visual builder and a live device preview,
integration settings, and logs with a remote shell.

Built with Vite, React and TypeScript.

## Run it

The Core must be running (`cd ../core-server-poc && npm start`). Or start
both at once from the repo root: `npm run dev` runs the Core (with its MQTT
broker) and this console (`npm run dev:provision` adds the web provisioner,
for setting up a panel), and Ctrl-C stops them all.

```bash
npm install
```

```bash
npm run dev
```

Open http://localhost:5173/console/ and sign in with the Core's token
(`DEV_BEARER_TOKEN` in `core-server-poc/.env`). In dev, Vite forwards the API
and the `/mqtt` WebSocket to the Core, so the browser never deals with the
Core's self-signed certificate.

For the Core to serve the console itself at `https://<core>:7000/console/`:

```bash
npm run build
```

## How it talks to the Core

| What | How |
|---|---|
| Devices, config library, catalog, sending configs, settings, diagnostics commands | Core HTTP API with the bearer token |
| Live presence, telemetry, log lines and config results | MQTT over WebSocket at `/mqtt` (the Core pipes it to the broker), read-only `console` login |

The token is kept in the browser's localStorage (`nodrige.token`) until you
sign out. It's sent only in the `Authorization` header, never in a URL.
Browsers can't set headers on a WebSocket, so to open `/mqtt` the console
first asks `POST /console/ticket` for a ticket and connects with
`/mqtt?ticket=…`. A ticket works once and expires after a minute, so a URL
that ends up in a log can't be reused. Each reconnect fetches a new one.

Presence comes from each panel's retained `devices/<id>/status` message:
`online` with its IP, firmware build and config version, or the broker's
last-will `offline`. Configs in the library are stored without a version; the
Core assigns one more than the device's current version when sending.

## Pages

Click the nodrige logo or name to go home (Devices).

- **Devices:** every panel with its live status, under its **alias**: a
  name you give it so it's easy to recognise (the pencil on its card or on
  its page, or **E**). Empty goes back to the device ID, which is always
  shown underneath. The panel shows its alias too, in its home header: the
  Core sends it when it's changed and whenever the panel comes online. Its
  page also sets the panel's **screen brightness** (5-100 %), sent the same
  way. Below them, once one has
  connected, the **provisioning gateways** (`ble-gateway-agent`): online or
  offline, idle or pairing, and their recent pairings with the panel each
  one added or why it failed. Gateways aren't devices, so they get no
  config and have no device page.
- **Device:** status (IP, firmware, config version), a **Restart** button
  (asks first, then waits until the panel is back online), live health from
  the panel's telemetry (CPU, memory, Wi-Fi, battery, chip temperature,
  updated every 2 s while the page is open), sending a config, and the
  results of past config pushes.
- **Configs:** the config library and the builder (below).
- **Settings:** one integration at a time from a side menu (tabs on narrower
  screens, a list on phones): Tuya / Smart Life, Spotify, Weather. Each field shows whether
  it's set here or in the Core's `.env`. Secrets can be replaced or cleared,
  never read back. Spotify has **Connect** / **Disconnect** and shows the
  redirect URI to add to the Spotify app.
- **Logs:** a terminal for a panel's serial log, streamed only while the page
  is open, or the Core's own log. Filter, pause, timestamps, download. On a
  panel, the prompt runs shell commands on the device: `help`, `stats`,
  `tasks`, `wifi`, `keys <chars>`, `broker` and `reboot` (asks first); `clear` empties
  the screen.

## Keyboard shortcuts

Press **?** anywhere (or **Shortcuts** in the sidebar) for the keys that
work on the current page. They're off while you type in a field, except
**⌘S** (save) and **Esc**. On Windows and Linux, ⌘ is Ctrl and ⌥ is Alt.

| Where | Keys |
|---|---|
| Devices, Configs | **↑ ↓** (or J K) select · **Enter** open · **Esc** clear |
| Devices | **E** edit the alias · **⌘C** copy the device ID |
| Device page | **E** edit the alias · **⌘C** copy the ID · **L** its logs · **Esc** back |
| Configs | **⌘D** duplicate · **Delete** delete (asks first) · **N** new |
| Config editor | **↑ ↓** select an item · **Enter** edit it · **Esc** stop editing · **N** add · **⌘C ⌘X ⌘V** copy, cut, paste · **⌘D** duplicate · **Delete** delete · **⌥↑ ⌥↓** move · **⌥→ ⌥←** into / out of a folder · **⌘Z ⇧⌘Z** undo, redo · **⌘S** save |

Pasting goes into a selected folder, or after the selected item, with new
unique IDs. The item clipboard lasts for the browser tab, so items can be
copied between configs; the copy also goes to the system clipboard as JSON.
Undo covers menu and property edits since the config was opened, not saves.

## Dashboards

A config can have a **dashboard**: pages a panel shows one after another,
such as the weather Overview (today and UV on one page), the UV index, the
player or device details. Set them up in the config editor's **Dashboard**
tab: pick pages, their seconds on screen, and how often data is re-read;
**Hide the header** drops the title bar so each page uses the whole screen,
and turning off **Rotate automatically** leaves page changes to the panel's
buttons. On the panel, BOOT shows the next page and holding BOOT opens the
menu; BOOT on the menu goes back to the dashboard.
The preview rotates through them with sample data.

Turn on **Dashboard mode** in that tab to make the dashboard what panels
with this config show: they boot into it and keep the screen on, BOOT opens
the menu, and 30 s without input brings the dashboard back. The editor then
opens on the Dashboard, with the menu under **Menu**. Without dashboard mode,
a **Dashboard item** in the menu (the tab offers to add one) opens the pages
on touch and knob panels.

The format is in the firmware's ARCHITECTURE.md §5.2.2.

## Config builder

Open a config to edit it in three panes:

- **Tree:** the menu, in panel order. Add tasks, switches, players, levels
  (a slider page bound to a task), folders and local actions; move items up/down, into the folder above (→) or out of their
  folder (←); delete. Items with errors are shown in red.
- **Properties:** label, ID, icon (from the firmware's built-in icons, or the
  built-in symbol), and per type: task ID, Tuya scene (from your Smart Life
  account), extra payload, wait-for-reply, shortcut-button behaviour; switch
  on/off scenes; local action; player task; level task, range, knob step and
  unit; messages inbox. Knob pages (levels, Volume and the timeout settings)
  have **Knob page** options: stay open until closed (on by default), and
  let the knob work with the screen off without waking it. Tasks, switches
  and actions also have **Confirmation**: ask on the panel before running,
  with an optional question and confirm-button label.
- **Preview:** the panel's menu at its real 320 × 172 size (scaled up), using
  the firmware's layout numbers (`src/preview/layout.ts`, copied from
  `esp32-c6-control/poc/src/menu.cpp`). Drag sideways to swipe pages, tap
  tiles: folders open, switches toggle, tasks show the spinner and ✓ and
  light up as the active scene, and items with a confirmation ask first. A
  player takes a page of its own, with sample content, and a level opens its
  slider page (not connected to the task). Untick **Online** to see remote tiles dimmed.
  Selecting an item in the tree turns the preview to it, and tapping a tile
  selects it in the tree.

The **JSON** tab edits the same config as text. Every change is checked
against the Core's schema; click an error to jump to its item. **Save** bumps
the config's version when its content changed; **Send** saves first if
needed.
