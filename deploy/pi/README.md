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

Give the Pi a certificate from a CA that lives on your computer, not on the
Pi. From the Mac:

```bash
deploy/pi/cert.sh bert@nodrige.local
```

The first run creates the CA in `~/.nodrige/ca`; its key (`ca-key.pem`)
never leaves your computer, so keep it there (and in your backups). Each run
issues a certificate for `<pi>.local`, `localhost` and the Pi's private IPs,
valid 397 days, and copies only that and the CA certificate to the Pi. Run it
again within a year, or after renaming the Pi or giving it a new IP.

The CA is limited to local names (`localhost`, `*.local`, private IPs): even
with its key, nobody could make a certificate your devices would accept for a
public website. Someone who gets into the Pi gets only its server key, good
for `nodrige.local` and nothing else.

Without the script, the Core makes its own CA on first start (same limits),
with the key in `core-server-poc/certs/` on the Pi. Fine for trying things
out, the script is the safer setup.

Trust the CA once on each device. The script prints its SHA-256
fingerprint: compare it on a device where you download it.

- **Mac:**

  ```bash
  sudo security add-trusted-cert -d -r trustRoot -k /Library/Keychains/System.keychain ~/.nodrige/ca/ca-cert.pem
  ```

  Safari and Chrome use it; restart Chrome if it's open. Firefox has its
  own list: Settings > Privacy & Security > Certificates > Import.
- **iPhone / iPad:** open https://nodrige.local:7000/ca.crt in Safari (accept
  the warning this once), install the profile in Settings > General > VPN &
  Device Management, then turn it on in Settings > General > About >
  Certificate Trust Settings.

- **Android:** browsers there can't look up `.local` names, so use the IP:
  https://192.168.0.133:7000/console/ (the certificate covers it). Get the
  CA from https://192.168.0.133:7000/ca.crt and install it in Settings >
  Security > Encryption & credentials > Install a certificate > CA
  certificate. Reserve the Pi's IP in your router (a DHCP reservation) so
  it doesn't change; if it does, run `cert.sh` again.

To stop trusting a CA on the Mac (e.g. one you replaced):

```bash
sudo security delete-certificate -c "nodrige local CA (nodrige)" /Library/Keychains/System.keychain
```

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
