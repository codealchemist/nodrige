#!/usr/bin/env bash
# From the Mac: puts nodrige on a Raspberry Pi and (re)starts it there.
#   deploy/pi/deploy.sh bert@192.168.0.133
# Builds the console here, copies it and these scripts over, and the first
# time also the Core's and the gateway's .env and the Core's data/ (devices,
# MQTT logins, configs, integrations). Then runs install.sh on the Pi.
# Run bootstrap.sh on the Pi once before (it needs sudo).
set -euo pipefail
host="${1:?usage: deploy.sh user@host}"
root="$(cd "$(dirname "$0")/../.." && pwd)"
stage="$(mktemp -d)"
trap 'rm -rf "$stage"' EXIT

echo "== building the console"
(cd "$root/web-console" && npm run build --silent >/dev/null)
cp -r "$root/web-console/dist" "$stage/console-dist"
cp "$root/deploy/pi/"*.sh "$root/deploy/pi/"*.service "$root/deploy/pi/"*.timer "$stage/"
mkdir -p "$stage/core-server-poc" "$stage/ble-gateway-agent"
cp "$root/core-server-poc/.env" "$stage/core-server-poc/.env"
[ -f "$root/ble-gateway-agent/.env" ] && cp "$root/ble-gateway-agent/.env" "$stage/ble-gateway-agent/.env"
cp -r "$root/core-server-poc/data" "$stage/data"

echo "== copying to $host"
ssh "$host" 'rm -rf ~/nodrige-deploy && mkdir -p ~/nodrige-deploy && chmod 700 ~/nodrige-deploy'
COPYFILE_DISABLE=1 tar --no-xattrs -C "$stage" -czf - . | ssh "$host" 'tar -C ~/nodrige-deploy -xzf -'

echo "== installing on $host"
ssh "$host" 'bash ~/nodrige-deploy/install.sh; rm -rf ~/nodrige-deploy/core-server-poc ~/nodrige-deploy/ble-gateway-agent ~/nodrige-deploy/data'
