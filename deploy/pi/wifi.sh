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
#     reconnects it, then reloads the driver (see the script below). Its
#     events and counters feed the Core's Messages and the console's Wi-Fi
#     page.
# Prints no network names. Safe to run again. bootstrap.sh runs it.
set -euo pipefail
if [ "$(id -u)" -ne 0 ]; then echo "Run it with sudo." >&2; exit 1; fi

# An earlier version wrote a global default NetworkManager doesn't support.
rm -f /etc/NetworkManager/conf.d/90-nodrige-reconnect.conf

echo "== Wi-Fi connections retry forever"
n=0
for uuid in $(nmcli -t -f UUID,TYPE connection show | awk -F: '$2 == "802-11-wireless" {print $1}'); do
  n=$((n + 1))
  # Already set: leave it. Modifying a connection makes NetworkManager
  # rewrite netplan and re-apply Wi-Fi, which has hung the Pi Zero W hard
  # enough for the hardware watchdog to reset it (Dec 2026, every run).
  if [ "$(nmcli -g connection.autoconnect-retries connection show "$uuid" 2>/dev/null)" = 0 ]; then
    echo "   connection $n: already set"
    continue
  fi
  echo "   connection $n: setting (Wi-Fi may drop for a moment; up to 2 min)..."
  # By UUID, errors hidden: NetworkManager's messages name the connection.
  if nmcli --wait 120 connection modify "$uuid" connection.autoconnect-retries 0 2>/dev/null; then
    echo "   connection $n: set"
  else
    echo "   connection $n: NetworkManager didn't confirm in time (the watchdog covers it)"
  fi
done

echo "== watchdog"
cat > /usr/local/sbin/nodrige-wifi-probe <<'EOF'
#!/usr/bin/env python3
# nodrige (deploy/pi/wifi.sh): does wlan0 still hear broadcasts? Sends a
# DHCP DISCOVER from the Pi's own MAC asking for a broadcast reply (the
# router offers the Pi's current address; no REQUEST follows, so nothing
# changes) and waits 4 s for the OFFER on a raw socket, leaving
# NetworkManager's DHCP client alone. Exit 0: a broadcast OFFER came;
# 2: it came, but sent directly (no test); 1: nothing came.
import random, socket, struct, sys, time

IF = "wlan0"
mac = bytes.fromhex(open(f"/sys/class/net/{IF}/address").read().strip().replace(":", ""))

def checksum(b):
    s = sum(struct.unpack(f"!{len(b)//2}H", b))
    s = (s >> 16) + (s & 0xFFFF)
    s += s >> 16
    return ~s & 0xFFFF

xid = random.getrandbits(32)
bootp = struct.pack("!BBBBIHH4s4s4s4s16s64s128s", 1, 1, 6, 0, xid, 0, 0x8000,
                    b"\0" * 4, b"\0" * 4, b"\0" * 4, b"\0" * 4, mac + b"\0" * 10, b"\0" * 64, b"\0" * 128)
payload = bootp + b"\x63\x82\x53\x63\x35\x01\x01\x37\x02\x01\x03\xff"
udp = struct.pack("!HHHH", 68, 67, 8 + len(payload), 0) + payload
ip = struct.pack("!BBHHHBBH4s4s", 0x45, 0, 20 + len(udp), random.randint(0, 65535), 0, 64, 17, 0, b"\0" * 4, b"\xff" * 4)
ip = ip[:10] + struct.pack("!H", checksum(ip)) + ip[12:]

s = socket.socket(socket.AF_PACKET, socket.SOCK_RAW, socket.htons(0x0800))
s.bind((IF, 0))
s.settimeout(0.5)
s.send(b"\xff" * 6 + mac + b"\x08\x00" + ip + udp)
t0 = time.time()
while time.time() - t0 < 4:
    try:
        f = s.recv(2048)
    except socket.timeout:
        continue
    if len(f) < 14 + 20 + 8 + 240 or f[23] != 17:
        continue
    u = 14 + (f[14] & 0x0F) * 4
    if struct.unpack("!H", f[u + 2:u + 4])[0] != 68:
        continue
    b = u + 8
    if f[b] == 2 and struct.unpack("!I", f[b + 4:b + 8])[0] == xid:
        sys.exit(0 if f[0:6] == b"\xff" * 6 else 2)
sys.exit(1)
EOF
chmod 755 /usr/local/sbin/nodrige-wifi-probe
cat > /usr/local/sbin/nodrige-wifi-watchdog <<'EOF'
#!/bin/sh
# nodrige (deploy/pi/wifi.sh): keep wlan0 usable, every 2 minutes.
#  1. Not connected: ask NetworkManager to connect it.
#  2. Connected but broken. Two tests:
#     - the router answering ping (the direct path): 3 misses in a row =
#       link dead;
#     - the broadcast probe: the Pi Zero W's BCM43430 can come back from a
#       reconnect still "connected" and reaching the internet, yet deaf to
#       broadcasts, so nothing on the LAN can reach it (Dec 2026: hours with
#       the panels offline). The probe (nodrige-wifi-probe) sends a DHCP
#       DISCOVER asking for a broadcast reply; no broadcast OFFER while the
#       plain ping works = deaf. 3 failures in a row count, and only once a
#       probe has passed since boot (a router that never broadcasts it:
#       then only the ping counts). It needs no other device on the LAN.
#     Either one: reconnect wlan0; if that hasn't helped by the next
#     verdict, reload the Wi-Fi driver. Actions back off while they don't
#     help: 10, 20, 40 ... at most 120 minutes apart; a passing check resets.
# Journal tag nodrige-wifi. For the Core (Messages, the console's Wi-Fi page):
#   /var/lib/nodrige-wifi/events.log  one JSON line per event (kept)
#   /run/nodrige-wifi/stats.json      counters since boot
nft=/usr/sbin/nft
st=/run/nodrige-wifi
lib=/var/lib/nodrige-wifi
mkdir -p "$st" "$lib"
now=$(date +%s)
log() { logger -t nodrige-wifi "$*"; }
get() { cat "$st/$1" 2>/dev/null || echo "${2:-0}"; }
put() { echo "$2" > "$st/$1"; }
inc() { put "$1" $(( $(get "$1") + 1 )); }
# event <kind> [<json fields>]
event() {
  echo "{\"ts\":$now,\"kind\":\"$1\"${2:+,$2}}" >> "$lib/events.log"
  if [ "$(wc -l < "$lib/events.log")" -gt 2000 ]; then
    tail -n 1000 "$lib/events.log" > "$lib/events.tmp" && mv "$lib/events.tmp" "$lib/events.log"
  fi
}
stats() {  # <verdict>
  [ -f "$st/boot" ] || put boot "$now"
  printf '{"since":%s,"at":%s,"verdict":"%s","checks":%s,"down":%s,"pingFail":%s,"probeOk":%s,"probeFail":%s,"probeUnclear":%s,"probeSkip":%s,"arp":%s,"backoff":%s}\n' \
    "$(get boot)" "$now" "$1" "$(get checks)" "$(get n_down)" "$(get n_pingfail)" "$(get n_probe_ok)" \
    "$(get n_probe_fail)" "$(get n_probe_unclear)" "$(get n_probe_skip)" "$(get arp)" "$(get backoff 600)" \
    > "$st/stats.tmp" && mv "$st/stats.tmp" "$st/stats.json"
}
inc checks

state="$(nmcli -t -g GENERAL.STATE device show wlan0 2>/dev/null | cut -d' ' -f1)"
if [ "$state" != "100" ]; then   # 100: connected
  if [ "$(get down_at)" = 0 ]; then put down_at "$now"; inc n_down; event down; fi
  log "wlan0 not connected (state ${state:-unknown}): asking NetworkManager to connect it"
  nmcli --wait 60 device connect wlan0 >/dev/null 2>&1 || true
  put ping_miss 0; put probe_miss 0
  stats down
  exit 0
fi
if [ "$(get down_at)" != 0 ]; then
  event up "\"downFor\":$(( now - $(get down_at) ))"
  put down_at 0
fi

# ARP requests received on wlan0: no longer a trigger, shown in the stats.
if ! $nft list table arp nodrige_wifi >/dev/null 2>&1; then
  printf '%s\n' 'table arp nodrige_wifi {' \
    '  chain input {' \
    '    type filter hook input priority 0; policy accept;' \
    '    meta iifname "wlan0" arp operation request counter' \
    '  }' '}' | $nft -f -
fi
arp=$($nft list table arp nodrige_wifi 2>/dev/null | sed -n 's/.*counter packets \([0-9]*\).*/\1/p' | head -n 1)
put arp "${arp:-0}"

gw=$(ip -4 route show default dev wlan0 2>/dev/null | awk '{ print $3; exit }')
pinged=0
if [ -n "$gw" ] && ! ping -c 2 -W 2 -I wlan0 "$gw" >/dev/null 2>&1; then
  inc ping_miss; inc n_pingfail
else
  put ping_miss 0; pinged=1
fi

# The broadcast probe, only when the plain ping works (else it says nothing).
probe=skip
if [ "$pinged" = 1 ] && [ -n "$gw" ]; then
  /usr/local/sbin/nodrige-wifi-probe
  case $? in 0) probe=ok ;; 2) probe=unclear ;; *) probe=fail ;; esac
fi
case $probe in
  ok)      inc n_probe_ok; put probe_miss 0; put probe_works 1 ;;
  fail)    inc n_probe_fail; inc probe_miss ;;
  unclear) inc n_probe_unclear; put probe_miss 0 ;;
  *)       inc n_probe_skip ;;
esac

deaf=0
[ "$(get probe_works)" = 1 ] && [ "$(get probe_miss)" -ge 3 ] && deaf=1
if [ "$(get ping_miss)" -lt 3 ] && [ "$deaf" = 0 ]; then
  if [ "$(get fails)" != 0 ] && { [ "$probe" = ok ] || [ "$probe" = unclear ]; }; then
    event recovered "\"after\":$(( now - $(get acted_at) ))"
    put fails 0; put backoff 600
  fi
  stats ok
  exit 0
fi

why="deaf to broadcasts ($(get probe_miss) probes failed)"
[ "$(get ping_miss)" -ge 3 ] && why="router not answering ping ($(get ping_miss) checks)"
backoff=$(get backoff 600)
if [ $(( now - $(get acted_at) )) -lt "$backoff" ]; then stats waiting; exit 0; fi

fails=$(( $(get fails) + 1 ))
put fails "$fails"; put acted_at "$now"; put ping_miss 0; put probe_miss 0
next=$(( backoff * 2 )); [ "$next" -gt 7200 ] && next=7200
put backoff "$next"
if [ "$fails" -ge 2 ] && [ $(( fails % 2 )) = 0 ]; then
  log "wlan0 connected but $why, after a reconnect: reloading the Wi-Fi driver"
  event reload "\"why\":\"$why\""
  stats reload
  modprobe -r brcmfmac_wcc brcmfmac 2>/dev/null; sleep 3; modprobe brcmfmac
else
  log "wlan0 connected but $why: reconnecting it"
  event reconnect "\"why\":\"$why\""
  stats reconnect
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
