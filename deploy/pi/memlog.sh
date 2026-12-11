#!/usr/bin/env bash
# One line of memory use, run every 10 min by nodrige-memlog.timer, so a slow
# leak or a memory squeeze shows up after the fact (the Pi's journal is kept
# in RAM only, so it doesn't survive a crash). Keeps the last ~2 weeks.
#   ~/nodrige-logs/memory.log:
#   time  avail=MB  swap=MB  core=MB broker=MB gateway=MB  top=<biggest other>
log="$HOME/nodrige-logs/memory.log"
mkdir -p "$(dirname "$log")"
mb() { awk -v k="$1" '$1 == k":" { printf "%d", $2 / 1024 }' /proc/meminfo; }
rss() {  # resident MB of a user service's main process, or "-"
  local pid
  pid=$(systemctl --user show -p MainPID --value "$1" 2>/dev/null)
  if [ -n "$pid" ] && [ "$pid" != 0 ] && [ -r "/proc/$pid/status" ]; then
    awk '/^VmRSS:/ { printf "%d", $2 / 1024 }' "/proc/$pid/status"
  else
    printf -- "-"
  fi
}
swap=$(( $(mb SwapTotal) - $(mb SwapFree) ))
top=$(ps -eo rss=,comm= --sort=-rss | awk '$2 != "node" { printf "%s:%d", $2, $1 / 1024; exit }')
echo "$(date '+%F %T') avail=$(mb MemAvailable) swap=$swap core=$(rss nodrige-core) broker=$(rss nodrige-broker) gateway=$(rss nodrige-gateway) top=$top load=$(cut -d' ' -f1 /proc/loadavg)" >> "$log"
# 144 lines a day: keep the last 2016 (14 days).
if [ "$(wc -l < "$log")" -gt 2200 ]; then
  tail -n 2016 "$log" > "$log.tmp" && mv "$log.tmp" "$log"
fi
