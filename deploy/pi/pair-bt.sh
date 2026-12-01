#!/usr/bin/env bash
# Pairs a Bluetooth gamepad or remote that pairs the usual way (DualShock 4,
# DualSense, camera-shutter remotes, Xiaomi Mi TV / Mi Box remotes, most
# others) with the Pi. bluetooth.sh, run first, makes the Pi ignore power keys,
# so a remote's Power button can't switch it off.
# Run on the Pi, with sudo:
#   sudo bash ~/pair-bt.sh             finds a gamepad or shutter remote by name
#   sudo bash ~/pair-bt.sh "My Remote" finds a device whose name contains that
# Put the controller in pairing mode first: on a DualShock 4 hold Share and
# PS until the light bar flashes quickly (DualSense: Create and PS). It turns
# Bluetooth on (bluetooth.sh), finds the controller, pairs, trusts and
# connects it. Afterwards, the PS button alone reconnects it.
# (A PS Move navigation controller or DualShock 3 can't pair like this:
# pair-nav.sh, from the Mac, over USB.)
set -euo pipefail
if [ "$(id -u)" -ne 0 ]; then echo "Run it with sudo." >&2; exit 1; fi
here="$(cd "$(dirname "$0")" && pwd)"
pattern="${1:-Wireless Controller|DualSense|Gamepad|Joy-Con|Pro Controller|Xbox|Shutter|Selfie|Xiaomi|MI RC|Remote}"

bash "$here/bluetooth.sh" >/dev/null
echo "Put the controller in pairing mode now (DualShock 4: hold Share + PS until the light flashes fast;"
echo "a shutter remote: switch it on, its light blinks; a Mi TV remote: hold Home + Menu, or Home + Back,"
echo "until its light blinks, close to the Pi)."
echo "== looking for it (up to 90 s)"
# Scan in the background the whole time: BlueZ forgets a device it only saw
# while scanning once the scan stops, so pairing has to happen during it.
bluetoothctl --timeout 150 scan on >/dev/null 2>&1 &
scanner=$!
trap 'kill $scanner 2>/dev/null || true' EXIT
mac=""
for _ in $(seq 1 45); do
  sleep 2
  # New devices only: one already paired (a remote set up earlier) can match too.
  paired="$(bluetoothctl devices Paired | awk '{print $2}')"
  mac="$(bluetoothctl devices | awk -v p="$pattern" -v skip="$paired" 'BEGIN {n = split(skip, s, "\n"); for (i = 1; i <= n; i++) old[s[i]] = 1} tolower($0) ~ tolower(p) && !($2 in old) {print $2; exit}')"
  [ -n "$mac" ] && break
done
if [ -z "$mac" ]; then
  echo "No controller found. Is it in pairing mode (light flashing)? Try again." >&2
  echo "Devices seen nearby (run it again with part of the right name in quotes):" >&2
  bluetoothctl devices | sed 's/^Device /   /' >&2
  exit 1
fi
name="$(bluetoothctl devices | awk -v m="$mac" '$2 == m {$1 = $2 = ""; sub(/^  /, ""); print; exit}')"
echo "   found $name ($mac)"

echo "== pairing"
# Bonding on just for this (Bluetooth LE remotes refuse a pairing that keeps
# no keys), off again when the script ends.
bluetoothctl pairable on >/dev/null
trap 'kill $scanner 2>/dev/null || true; bluetoothctl pairable off >/dev/null 2>&1 || true' EXIT
bluetoothctl --agent NoInputNoOutput pair "$mac" || true  # "already paired" is fine
bluetoothctl trust "$mac" >/dev/null
kill $scanner 2>/dev/null || true
bluetoothctl connect "$mac" || true
bluetoothctl info "$mac" | grep -E "Paired|Trusted|Connected" || true
echo "Done: it should show up in the console's Controllers page. Next time, the PS button alone connects it."
