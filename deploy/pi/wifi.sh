#!/usr/bin/env bash
# Keeps the Pi reconnecting to Wi-Fi, run with sudo on the Pi:
#   sudo bash wifi.sh
# NetworkManager gives up on a connection after 4 failed attempts, so when
# the router restarts (a minute or two away) the Pi stayed offline until it
# was rebooted. Two fixes:
#   - each Wi-Fi connection retries forever (autoconnect-retries 0). Raspberry
#     Pi OS keeps them in netplan, which NetworkManager writes back to, slowly.
#     (NetworkManager has no global default for this.)
#   - a watchdog (nodrige-wifi-watchdog.timer): every 2 minutes, if wlan0
#     isn't connected, it asks NetworkManager to connect it; if it's
#     connected but deaf to broadcasts or can't reach the router, it
#     reconnects it, then reloads the driver (see the script below).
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
# nodrige (deploy/pi/wifi.sh): keep wlan0 usable, every 2 minutes.
#  1. Not connected: ask NetworkManager to connect it.
#  2. Connected but broken: the Pi Zero W's BCM43430 can come back from a
#     reconnect still "connected" and reaching the internet, yet deaf to
#     broadcasts (its group key lost): other devices' ARP requests never
#     arrive, so nothing on the LAN can reach it. Seen as hours with the
#     panels offline. Two tests, kept across checks:
#       - ARP requests received (an nftables counter): a home LAN sends them
#         all the time; none for 10 minutes = deaf to broadcasts;
#       - the router answering ping: 3 misses in a row = link dead.
#     Either one: reconnect wlan0; if that hasn't helped by the next
#     verdict, reload the Wi-Fi driver. At most one action per 10 minutes.
# Logs to the journal as nodrige-wifi; state in /run/nodrige-wifi.
nft=/usr/sbin/nft
st=/run/nodrige-wifi
mkdir -p "$st"
now=$(date +%s)
log() { logger -t nodrige-wifi "$*"; }
get() { cat "$st/$1" 2>/dev/null || echo "${2:-0}"; }
put() { echo "$2" > "$st/$1"; }

state="$(nmcli -t -g GENERAL.STATE device show wlan0 2>/dev/null | cut -d' ' -f1)"
if [ "$state" != "100" ]; then   # 100: connected
  log "wlan0 not connected (state ${state:-unknown}): asking NetworkManager to connect it"
  nmcli --wait 60 device connect wlan0 >/dev/null 2>&1 || true
  put arp_at "$now"; put ping_miss 0
  exit 0
fi

# ARP requests received on wlan0 (the table is created once per boot).
if ! $nft list table arp nodrige_wifi >/dev/null 2>&1; then
  printf '%s\n' 'table arp nodrige_wifi {' \
    '  chain input {' \
    '    type filter hook input priority 0; policy accept;' \
    '    meta iifname "wlan0" arp operation request counter' \
    '  }' '}' | $nft -f -
fi
arp=$($nft list table arp nodrige_wifi 2>/dev/null | sed -n 's/.*counter packets \([0-9]*\).*/\1/p')
arp=${arp:-0}
if [ "$arp" != "$(get arp -1)" ]; then put arp "$arp"; put arp_at "$now"; fi
quiet=$(( now - $(get arp_at "$now") ))

gw=$(ip -4 route show default dev wlan0 2>/dev/null | awk '{ print $3; exit }')
if [ -n "$gw" ] && ! ping -c 2 -W 2 -I wlan0 "$gw" >/dev/null 2>&1; then
  put ping_miss $(( $(get ping_miss) + 1 ))
else
  put ping_miss 0
fi
miss=$(get ping_miss)

if [ "$quiet" -lt 600 ] && [ "$miss" -lt 3 ]; then put fails 0; exit 0; fi
[ $(( now - $(get acted_at) )) -lt 600 ] && exit 0   # give the last action time

why="no ARP requests for $((quiet / 60)) min"
[ "$miss" -ge 3 ] && why="router not answering ping ($miss checks)"
fails=$(( $(get fails) + 1 ))
put fails "$fails"; put acted_at "$now"; put arp_at "$now"; put ping_miss 0
if [ "$fails" -ge 2 ]; then
  log "wlan0 connected but $why, after a reconnect: reloading the Wi-Fi driver"
  modprobe -r brcmfmac_wcc brcmfmac 2>/dev/null; sleep 3; modprobe brcmfmac
  put fails 0
else
  log "wlan0 connected but $why: reconnecting it"
  nmcli device disconnect wlan0 >/dev/null 2>&1
  sleep 2
  nmcli --wait 60 device connect wlan0 >/dev/null 2>&1 || true
fi
EOF
chmod 755 /usr/local/sbin/nodrige-wifi-watchdog
cat > /etc/systemd/system/nodrige-wifi-watchdog.service <<'EOF'
[Unit]
Description=nodrige: reconnect Wi-Fi if it's down or broken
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
