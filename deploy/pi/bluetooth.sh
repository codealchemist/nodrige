#!/usr/bin/env bash
# Bluetooth on the Pi for nodrige, run with sudo on the Pi:
#   sudo bash bluetooth.sh                 turns Bluetooth on (it ships soft-blocked),
#                                          lets BlueZ accept Sony controllers, and
#                                          makes power keys (a remote's Power) do nothing
#   sudo bash bluetooth.sh <controller>    the same, and trusts that controller's
#                                          Bluetooth address (from pair-nav.py)
# Sony's PS3-era controllers (the PS Move navigation controller among them)
# don't bond: they're paired by writing the Pi's address into them over USB
# (pair-nav.py, from the Mac) and the Pi accepts them as trusted devices.
# Safe to run again. bootstrap.sh runs the first part.
set -euo pipefail
if [ "$(id -u)" -ne 0 ]; then echo "Run it with sudo." >&2; exit 1; fi
nav="${1:-}"
if [ -n "$nav" ] && ! [[ "$nav" =~ ^([0-9A-Fa-f]{2}:){5}[0-9A-Fa-f]{2}$ ]]; then
  echo "Not a Bluetooth address: $nav" >&2
  exit 1
fi
# Sony product id (hex): 042f navigation controller (default), 0268 DualShock 3.
# The kernel's hid-sony picks its button mapping from it.
product="${2:-042f}"
case "${product,,}" in
  042f) model="Navigation Controller" ;;
  0268) model="PLAYSTATION(R)3 Controller" ;;
  *) echo "Unknown controller product: $product (042f or 0268)" >&2; exit 1 ;;
esac

echo "== power keys ignored"
# A remote's Power (or Sleep) key is the same key as a computer's power
# button, and by default systemd-logind shuts the machine down on it: a TV
# remote paired with the Pi would switch it off. The Pi has no power button,
# so nothing is lost; the Core still sees the key for its own actions.
mkdir -p /etc/systemd/logind.conf.d
cat > /etc/systemd/logind.conf.d/90-nodrige-keys.conf <<'EOF'
# nodrige (deploy/pi/bluetooth.sh): remotes and controllers paired with the
# Pi mustn't power it off, suspend or reboot it.
[Login]
HandlePowerKey=ignore
HandlePowerKeyLongPress=ignore
HandleRebootKey=ignore
HandleRebootKeyLongPress=ignore
HandleSuspendKey=ignore
HandleSuspendKeyLongPress=ignore
HandleHibernateKey=ignore
HandleHibernateKeyLongPress=ignore
EOF
systemctl reload systemd-logind

echo "== Bluetooth on"
rfkill unblock bluetooth
conf=/etc/bluetooth/input.conf
# Sony controllers connect without bonding, which BlueZ refuses by default.
if grep -qE '^\s*ClassicBondedOnly\s*=\s*false' "$conf"; then
  :
elif grep -qE '^\s*#?\s*ClassicBondedOnly' "$conf"; then
  sed -i -E 's/^\s*#?\s*ClassicBondedOnly\s*=.*/ClassicBondedOnly=false/' "$conf"
else
  printf '\n[General]\nClassicBondedOnly=false\n' >> "$conf"
fi
# Controllers connect to the Pi (the PS button), so the Pi must accept
# incoming connections (page scan). BlueZ only turns that on for devices it
# bonded itself, so a small service turns it on after bluetoothd starts. (Not
# an ExecStartPost in bluetooth.service: a hung btmgmt there takes bluetoothd
# down with it.)
rm -f /etc/systemd/system/bluetooth.service.d/nodrige-connectable.conf
rmdir /etc/systemd/system/bluetooth.service.d 2>/dev/null || true
cat > /etc/systemd/system/nodrige-bt-connectable.service <<'EOF'
[Unit]
Description=nodrige: accept incoming Bluetooth connections (game controllers)
After=bluetooth.service
BindsTo=bluetooth.service

[Service]
Type=oneshot
# BlueZ's Adapter1.Connectable (btmgmt hangs when run without a terminal).
# Retries while bluetoothd brings the adapter up.
ExecStart=/bin/sh -c 'for i in 1 2 3 4 5 6 7 8 9 10; do timeout 5 busctl set-property org.bluez /org/bluez/hci0 org.bluez.Adapter1 Connectable b true 2>/dev/null && exit 0; sleep 2; done; exit 1'
TimeoutStartSec=60

[Install]
WantedBy=bluetooth.service
EOF
systemctl daemon-reload
systemctl enable nodrige-bt-connectable.service >/dev/null 2>&1
systemctl restart bluetooth
systemctl restart nodrige-bt-connectable.service || true
bluetoothctl power on >/dev/null || true
echo "   accepts connections: $(busctl get-property org.bluez /org/bluez/hci0 org.bluez.Adapter1 Connectable 2>/dev/null || echo unknown)"

if [ -n "$nav" ]; then
  nav="${nav^^}"
  adapter="$(bluetoothctl list | awk '/Controller/{print $2; exit}')"
  adapter="${adapter^^}"
  dir="/var/lib/bluetooth/$adapter/$nav"
  echo "== trusting $nav on adapter $adapter"
  systemctl stop bluetooth
  mkdir -p "$dir"
  # What BlueZ's sixaxis plugin writes when a controller is paired by cable.
  cat > "$dir/info" <<EOF
[General]
Name=$model
Class=0x000508
SupportedTechnologies=BR/EDR;
Trusted=true
Blocked=false
Services=00001124-0000-1000-8000-00805f9b34fb;

[DeviceID]
Source=2
Vendor=1356
Product=$((16#$product))
Version=0
EOF
  chmod 600 "$dir/info"
  systemctl start bluetooth
  sleep 2
  bluetoothctl power on >/dev/null || true
  echo "Done: press the controller's PS button to connect it."
else
  echo "Done."
fi
bluetoothctl show | grep -E "Powered|PowerState" || true
