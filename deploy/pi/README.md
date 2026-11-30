# nodrige on a Raspberry Pi

Runs the MQTT broker, the Core (API, web console, broker discovery) and the
BLE gateway as systemd user services that start at boot and restart if they
crash. Tested on a Pi Zero W (Raspberry Pi OS 13, 32-bit).

## Set up

1. Flash Raspberry Pi OS Lite with Raspberry Pi Imager: set the user, Wi-Fi
   and SSH (key) there. No keyboard needed.
2. Copy `bootstrap.sh` to the Pi and run it once, with sudo:

   ```bash
   scp deploy/pi/bootstrap.sh bert@<pi>:
   ssh -t bert@<pi> 'sudo bash ~/bootstrap.sh'
   ```

   Packages, Node.js 22 (the unofficial ARMv6 build on a Zero), Bluetooth for
   Node without root, services without a login, and the hostname `nodrige`
   (`HOSTNAME_NEW=...` for another). 10-20 min on a Zero W.
3. From the Mac:

   ```bash
   deploy/pi/deploy.sh bert@nodrige.local
   ```

   Builds the console, copies it, and the first time also the Core's and
   the gateway's `.env` and the Core's `data/`. On the Pi, `install.sh`
   resets both repos to GitHub (push first), runs `npm ci` when a lockfile
   changed and restarts the services. Run it again for every update.

The console is then at https://nodrige.local:7000/console/.

## HTTPS without warnings

The Core creates a local certificate authority on first start and issues its
own certificate from it, covering `nodrige.local`, `localhost` and the Pi's
IPs (a new one is issued by itself when those change). Trust the CA once on
each device:

- **Mac:** download it and add it to the System keychain:

  ```bash
  curl -sko /tmp/nodrige-ca.crt https://nodrige.local:7000/ca.crt
  ```

  ```bash
  sudo security add-trusted-cert -d -r trustRoot -k /Library/Keychains/System.keychain /tmp/nodrige-ca.crt
  ```

  Safari and Chrome use it; restart Chrome if it's open. Firefox has its
  own list: Settings > Privacy & Security > Certificates > Import.
- **iPhone / iPad:** open https://nodrige.local:7000/ca.crt in Safari (accept
  the warning this once), install the profile in Settings > General > VPN &
  Device Management, then turn it on in Settings > General > About >
  Certificate Trust Settings.

The CA's private key stays on the Pi (`core-server-poc/certs/ca-key.pem`).
Anyone with it could issue certificates your devices trust, so don't copy it
around. Deleting `certs/` makes a new CA, which you'd trust again.

## Manage

```bash
ssh bert@nodrige.local 'systemctl --user status nodrige-broker nodrige-core nodrige-gateway'
```

```bash
ssh bert@nodrige.local 'systemctl --user restart nodrige-core'
```

Logs go to the journal only if it's kept on disk (once:
`sudo mkdir -p /var/log/journal && sudo systemctl restart systemd-journald`),
then `journalctl --user -u nodrige-core -f`.
