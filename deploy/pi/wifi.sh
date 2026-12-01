#!/usr/bin/env bash
# Keeps the Pi reconnecting to Wi-Fi, run with sudo on the Pi:
#   sudo bash wifi.sh
# NetworkManager gives up on a connection after 4 failed attempts, so when
# the router restarts (a minute or two away) the Pi stayed offline until it
# was rebooted. Two fixes:
#   - each Wi-Fi connection retries forever (autoconnect-retries 0). Raspberry
#     Pi OS keeps them in netplan, which NetworkManager writes back to, slowly.
#     (NetworkManager has no global default for this.)
#   - a watchdog: every 2 minutes, if wlan0 isn't connected, it asks
#     NetworkManager to connect it (nodrige-wifi-watchdog.timer).
# Prints no network names. Safe to run again. bootstrap.sh runs it.
set -euo pipefail
if [ "$(id -u)" -ne 0 ]; then echo "Run it with sudo." >&2; exit 1; fi

# An earlier version wrote a global default NetworkManager doesn't support.
rm -f /etc/NetworkManager/conf.d/90-nodrige-reconnect.conf

echo "== Wi-Fi connections retry forever"
n=0
for uuid in $(nmcli -t -f UUID,TYPE connection show | awk -F: '$2 == "802-11-wireless" {print $1}'); do
  n=$((n + 1))
  # By UUID, errors hidden: NetworkManager's messages name the connection.
  if nmcli --wait 120 connection modify "$uuid" connection.autoconnect-retries 0 2>/dev/null; then
    echo "   connection $n: set"
  else
    echo "   connection $n: NetworkManager didn't confirm in time (the watchdog covers it)"
  fi
done

echo "== watchdog"
cat > /usr/local/sbin/nodrige-wifi-watchdog <<'EOF'
#!/bin/sh
# nodrige (deploy/pi/wifi.sh): reconnect wlan0 if it's down.
state="$(nmcli -t -g GENERAL.STATE device show wlan0 2>/dev/null | cut -d' ' -f1)"
[ "$state" = "100" ] && exit 0   # 100: connected
logger -t nodrige-wifi "wlan0 not connected (state ${state:-unknown}): asking NetworkManager to connect it"
nmcli --wait 60 device connect wlan0 >/dev/null 2>&1 || true
EOF
chmod 755 /usr/local/sbin/nodrige-wifi-watchdog
cat > /etc/systemd/system/nodrige-wifi-watchdog.service <<'EOF'
[Unit]
Description=nodrige: reconnect Wi-Fi if it's down
After=NetworkManager.service

[Service]
Type=oneshot
ExecStart=/usr/local/sbin/nodrige-wifi-watchdog
EOF
cat > /etc/systemd/system/nodrige-wifi-watchdog.timer <<'EOF'
[Unit]
Description=nodrige: check Wi-Fi every 2 minutes

[Timer]
OnBootSec=3min
OnUnitActiveSec=2min

[Install]
WantedBy=timers.target
EOF
systemctl daemon-reload
systemctl enable --now nodrige-wifi-watchdog.timer >/dev/null 2>&1
echo "   checks every 2 minutes ($(systemctl is-active nodrige-wifi-watchdog.timer))"
