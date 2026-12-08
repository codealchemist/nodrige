# watch-app

A Zepp OS app for the Amazfit T-Rex 3 (round 480×480, API level 4.0) that shows
a nodrige config's menu and runs its items: switches, scenes, levels and the
Spotify player.

**Status:** spike. It builds, and the companion service ↔ Core path is tested in Node
against the Core's `/watch` routes. It hasn't run on a watch or in the Zepp
simulator yet.

## How it talks to the Core

The watch has no network access of its own: Zepp OS gives apps no Wi-Fi,
sockets or `fetch`. Everything goes through the Zepp app on your phone:

```
watch page ──Bluetooth (zml request)──▶ companion service ──HTTP(S), home Wi-Fi──▶ Core /watch/*
 (page/)                                (app-side/, inside the Zepp app)          (core-server-poc/src/watch)
```

- `nodrige.view` → `GET /watch/view`: the menu of the config the console gave this
  watch. It's fetched each time the app opens, and the Core answers `unchanged` when
  the watch already has that config and version.
- `nodrige.state` → `GET /watch/state`: switches, levels and the player, read every
  4 s **only while a page is on screen**. The Core caches reads for 2.5 s, so
  Tuya and Spotify aren't called once per poll.
- `nodrige.run` → `POST /watch/run`: a tap. Items run exactly as a paired game
  controller runs them, as task events from `watch-<name>`.

Panel-only pages (Settings, the inbox, the panel's own Weather and Volume
pages) are left out of the watch's menu.

## Install on the watch

1. On the phone, turn on developer mode in the Zepp app: **Device → T-Rex 3 →
   General → Developer Mode** (a switch in current versions). Older versions:
   Profile → Settings → About, then tap the Zepp icon 7 times.
2. Here:

   ```bash
   npm install
   npm run defaults -- --core http://192.168.0.133:7080    # once: prefills the Core address (not in git)
   npx zeus login                                          # Zepp developer account (free)
   npm run preview                                         # pick "Amazfit T-Rex 3"
   ```

   Scan the QR code it prints from the Zepp app: **Device → T-Rex 3 → General →
   Developer Mode → Scan**. `npm run build` only builds the package (`dist/*.zab`).
3. Pair it. In the nodrige console, open **Watches** and tap **Add a watch**:
   the Core listens for a pairing request for 2 minutes. In the Zepp app, open
   the T-Rex 3's app list → **nodrige** → settings and tap **Pair**. The page
   shows a 4-digit number, and the console shows the request with the same
   number: pick a name and config (or "Re-pair" an existing watch) and tap
   **Approve**. The phone collects the
   watch's token and shows "Paired".

   The watch's token opens only the `/watch` routes. The console decides its
   config; changing it there changes the watch's menu the next time the app
   opens. **Remove** in the console unpairs it. Nothing secret is built into
   the app: `zeus preview` uploads it to Zepp's servers. The Core turns
   pairing requests away unless the console is listening, and the first one
   it takes ends the listening, so nobody on the network can flood the console.
   A request waits 10 minutes; nothing is paired without the console.

### Why plain HTTP (port 7080)

Android apps, the Zepp app included, don't trust certificates from CAs you
installed yourself, so `https://<pi>:7000` fails with "Can't reach". The Pi's
`core-server-poc/.env` has `WATCH_HTTP_PORT=7080`, which serves only `/watch`
over plain HTTP. On the home network it carries the pairing request and the
watch's token, which opens only `/watch`.

### If the app says it can't reach the Core

The Core's HTTPS certificate comes from nodrige's own local CA. If the Zepp app won't
trust it, or can't resolve `nodrige.local`, use the Pi's IP and turn on the
watch-only plain-HTTP port in `core-server-poc/.env`:

```
WATCH_HTTP_PORT=7080
```

Then set the Core address to `http://<pi-ip>:7080`. That port serves only `/watch`
and `/health`, behind the same token. Use it on the home network only.

## Staying open

The app asks Zepp OS to reopen it on the same page when the screen wakes
(`setWakeUpRelaunch`), instead of the watch face, so the Spotify page stays
put while you use it. Back leaves it as usual. The menu is kept on the watch,
so a reopened page draws at once and then checks with the Core. The screen
itself still turns off on its normal timeout.

## The phone's player

Zepp OS gives apps no way to set the phone's volume or open the Music app's
volume page, and Spotify won't set the volume on a phone. The button at the
bottom of the Spotify page (a phone with a play triangle) opens the watch's
own **Music** app: the phone's player, with playback and volume for the
phone. Opening nodrige again within 10 minutes comes back to the Spotify page.

## Battery

The watch never turns on Wi-Fi. Polling uses the Bluetooth link the watch
already keeps open to the phone, and it stops when you leave the page or the app
closes. The screen being on while you use the app costs more than the polling.

## Layout

```
app.json            targets round screens; API 3.6+ (zml needs it)
app.js              shared menu between pages
page/index.page.js  the menu or a folder; tiles, polling, taps
page/icons.js       the icon names the app ships (made by scripts/icons.py)
assets/common.r/    app icon, header logo, icons/ (made by scripts/icons.py)
app-side/index.js   companion service: the Core calls
setting/index.js    settings page in the Zepp app
```

Icons: each item shows its panel icon (the config's `icon`), taken from
esp32-c6-control's `data/icons_src/icons8`. After adding one there, run
`python3 scripts/icons.py` (needs Pillow) and commit what it writes. In a
folder with a player, the tasks and switches next to it become one row of
icon buttons under it, with the folder's icon (Spotify's logo) at the top, all
on one screen; a level (Brightness) is a row with its value that opens its
own page with a tall slider (drag or tap; it sends the value when you let
go) and - / +; a task with `confirm` (Skip & drop) shows a trash icon
and its short word, and needs a second tap. The panel icons are by Icons8 (https://icons8.com).

The `appId` (1000101) is a placeholder. Register the app in the Zepp developer
console for a real one if it ever leaves developer mode.
