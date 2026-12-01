#!/usr/bin/env bash
# One-time admin setup of a Raspberry Pi for nodrige. Run on the Pi:
#   sudo bash ~/nodrige-deploy/bootstrap.sh
# Installs the build tools and Bluetooth libraries the BLE gateway compiles
# against, Node.js 22 (official build, or the unofficial ARMv6 one on a Pi
# Zero / Zero W), lets Node use Bluetooth without root, and lets the user's
# services run without anyone logged in, and names the Pi "nodrige" (so the
# console is at https://nodrige.local:7000/console/; HOSTNAME_NEW=... for
# another name), and keeps it reconnecting to Wi-Fi after the router
# restarts (wifi.sh). Safe to run again.
set -euo pipefail

NODE_VERSION="${NODE_VERSION:-v22.23.5}"
HOSTNAME_NEW="${HOSTNAME_NEW:-nodrige}"
USER_NAME="${SUDO_USER:-$(logname)}"
if [ "$(id -u)" -ne 0 ]; then echo "Run it with sudo." >&2; exit 1; fi

echo "== packages"
apt-get update
apt-get install -y git build-essential python3 openssl curl xz-utils bluez libbluetooth-dev libudev-dev libcap2-bin

echo "== Node.js $NODE_VERSION"
case "$(uname -m)" in
  armv6l) base="https://unofficial-builds.nodejs.org/download/release/$NODE_VERSION"; arch=armv6l ;;  # Pi Zero / Zero W
  armv7l) base="https://nodejs.org/dist/$NODE_VERSION"; arch=armv7l ;;
  aarch64) base="https://nodejs.org/dist/$NODE_VERSION"; arch=arm64 ;;
  *) echo "Unsupported CPU $(uname -m)" >&2; exit 1 ;;
esac
file="node-$NODE_VERSION-linux-$arch.tar.xz"
if [ "$(/usr/local/bin/node -v 2>/dev/null || true)" != "$NODE_VERSION" ]; then
  tmp=$(mktemp -d)
  curl -fsSL "$base/$file" -o "$tmp/$file"
  curl -fsSL "$base/SHASUMS256.txt" -o "$tmp/SHASUMS256.txt"
  (cd "$tmp" && grep " $file\$" SHASUMS256.txt | sha256sum -c -)   # refuse a corrupted download
  tar -xJf "$tmp/$file" -C /usr/local --strip-components=1 --no-same-owner
  rm -rf "$tmp"
fi
node -v

echo "== Bluetooth for Node without root (the BLE gateway)"
setcap cap_net_raw,cap_net_admin+eip "$(readlink -f /usr/local/bin/node)"
systemctl enable --now bluetooth
# On (Raspberry Pi OS ships it soft-blocked) and ready for Sony controllers.
bash "$(dirname "$0")/bluetooth.sh"
bash "$(dirname "$0")/wifi.sh"

echo "== services keep running without a login ($USER_NAME)"
loginctl enable-linger "$USER_NAME"

echo "== hostname $HOSTNAME_NEW (reachable as $HOSTNAME_NEW.local)"
apt-get install -y avahi-daemon
old="$(hostname)"
if [ "$old" != "$HOSTNAME_NEW" ]; then
  hostnamectl set-hostname "$HOSTNAME_NEW"
  sed -i "s/\b$old\b/$HOSTNAME_NEW/g" /etc/hosts
fi
grep -q "\b$HOSTNAME_NEW\b" /etc/hosts || echo "127.0.1.1 $HOSTNAME_NEW" >> /etc/hosts
systemctl restart avahi-daemon

echo "Done. The rest is deploy.sh, from the Mac, with no sudo."
