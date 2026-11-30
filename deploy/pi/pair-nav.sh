#!/usr/bin/env bash
# Pairs a PS Move navigation controller (or a DualShock 3) with the Pi, from
# the Mac, for when the Pi has no USB port free (a Pi Zero W without an OTG
# adapter):
#   1. connect the controller to the Mac with its USB cable
#   2. deploy/pi/pair-nav.sh bert@nodrige.local
# It reads the Pi's Bluetooth address, writes it into the controller over USB
# (the "pairing" these controllers have: they connect to whatever address is
# stored in them), then trusts the controller on the Pi (bluetooth.sh, asks
# for the Pi's sudo password). Unplug it and press its PS button: it
# connects to the Pi. Needs Python 3; installs the hidapi package into
# ~/.nodrige/venv the first time.
set -euo pipefail
host="${1:?usage: pair-nav.sh user@host}"
here="$(cd "$(dirname "$0")" && pwd)"
venv="$HOME/.nodrige/venv"

if [ ! -x "$venv/bin/python" ]; then
  echo "== setting up $venv (hidapi, to talk to the controller over USB)"
  python3 -m venv "$venv"
  "$venv/bin/pip" install --quiet hidapi
fi

echo "== the Pi's Bluetooth address"
pi="$(ssh "$host" "bluetoothctl list | awk '/Controller/{print \$2; exit}'")"
if ! [[ "$pi" =~ ^([0-9A-Fa-f]{2}:){5}[0-9A-Fa-f]{2}$ ]]; then
  echo "Couldn't read the Pi's Bluetooth address (got \"$pi\"): is bluetoothd running there?" >&2
  exit 1
fi
echo "   $pi"

echo "== the controller (on USB)"
# The Python goes to a file first: macOS's bash 3.2 misparses a heredoc
# inside $( ) when the code has parentheses.
py="$(mktemp)"
trap 'rm -f "$py"' EXIT
cat > "$py" <<'EOF'
import sys
import hid

SONY = 0x054C
MODELS = {0x042F: "PS Move navigation controller", 0x0268: "DualShock 3 / Sixaxis"}
pi = bytes(int(x, 16) for x in sys.argv[1].split(":"))

dev = None
for d in hid.enumerate(SONY):
    if d["product_id"] in MODELS:
        dev = d
        break
if not dev:
    sys.exit("No PS Move navigation controller (or DualShock 3) on USB. Check the cable carries data "
             "(some only charge), plug it straight into the Mac, and press the PS button once.")
print(f"   {MODELS[dev['product_id']]}", file=sys.stderr)

h = hid.device()
h.open_path(dev["path"])

def report(rid, size):
    data = bytes(h.get_feature_report(rid, size))
    if len(data) < size:
        sys.exit(f"Short reply from the controller (report {rid:#x}: {len(data)} bytes).")
    return data

def fmt(b):
    return ":".join(f"{x:02X}" for x in b)

# The layouts, as the controller sends them (checked on macOS with a
# DualShock 3): 0xF2 starts with its id and has the controller's own address
# at bytes 4-9; 0xF5 starts 01 00, then the address it connects to. hidapi
# sends the id byte as the first byte of a feature report, and the
# controller takes the address from bytes 2-7, so [F5, 00, address] sets it.
own = report(0xF2, 18)[4:10]
before = report(0xF5, 8)[2:8]
print(f"   its address: {fmt(own)}", file=sys.stderr)
print(f"   connects to: {fmt(before)}", file=sys.stderr)
if before != pi:
    h.send_feature_report([0xF5, 0x00, *pi])
    after = report(0xF5, 8)[2:8]
    if after != pi:
        sys.exit(f"Couldn't write the Pi's address (it still says {fmt(after)}).")
    print(f"   now connects to the Pi ({fmt(after)})", file=sys.stderr)
else:
    print("   already set to the Pi", file=sys.stderr)
h.close()
print(f"{fmt(own)} {dev['product_id']:04x}")
EOF
out="$("$venv/bin/python" "$py" "$pi")" || exit 1
nav="${out% *}"
product="${out#* }"

echo "== trusting $nav on the Pi (asks for the Pi's sudo password)"
scp -q "$here/bluetooth.sh" "$host:bluetooth.sh"
ssh -t "$host" "sudo bash ~/bluetooth.sh $nav $product"
echo "Unplug the controller and press its PS button: it should show up in the console's Controllers page."
