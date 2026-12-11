#!/usr/bin/env bash
# Makes the Pi Zero W survive (and explain) a hang. Run once with sudo:
#   sudo bash ~/nodrige-deploy/hardening.sh
#
# 1. Journal on disk: Raspberry Pi OS keeps it in RAM (40-rpi-volatile-
#    storage.conf), so a crash takes the logs with it. Capped at 50 MB and
#    synced every minute (SD wear stays low; errors sync at once).
# 2. Hardware watchdog: systemd pets the BCM2835 watchdog; if the system
#    stops responding for 15 s, the chip reboots it.
# 3. No daily apt jobs: apt update / unattended-upgrades need well over
#    100 MB on top of the Node services and can push the 426 MB Pi into
#    swapping itself to a standstill. Update by hand instead:
#      sudo apt update && sudo apt upgrade
# Undo: remove the two .conf files below, `systemctl unmask apt-daily.timer
# apt-daily-upgrade.timer`, and reboot.
set -euo pipefail
[ "$(id -u)" = 0 ] || { echo "run with sudo"; exit 1; }

mkdir -p /etc/systemd/journald.conf.d
cat > /etc/systemd/journald.conf.d/50-nodrige-persistent.conf <<'CONF'
[Journal]
Storage=persistent
SystemMaxUse=50M
SyncIntervalSec=1m
CONF
mkdir -p /var/log/journal
systemd-tmpfiles --create --prefix /var/log/journal
systemctl restart systemd-journald
journalctl --flush
echo "journal: on disk ($(journalctl --disk-usage | grep -o '[0-9.]*[KMG]' | head -1))"

mkdir -p /etc/systemd/system.conf.d
cat > /etc/systemd/system.conf.d/50-nodrige-watchdog.conf <<'CONF'
[Manager]
RuntimeWatchdogSec=15
RebootWatchdogSec=2min
CONF
systemctl daemon-reexec
echo "watchdog: $(systemctl show -p RuntimeWatchdogUSec --value) (15 s)"

systemctl disable --now apt-daily.timer apt-daily-upgrade.timer >/dev/null 2>&1 || true
systemctl mask apt-daily.timer apt-daily-upgrade.timer >/dev/null
echo "apt timers: $(systemctl is-enabled apt-daily.timer apt-daily-upgrade.timer | tr '\n' ' ')"
