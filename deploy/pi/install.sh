#!/usr/bin/env bash
# Runs on the Pi as the normal user (deploy.sh calls it over SSH): gets or
# updates both repos, installs the Node dependencies, and (re)starts the
# services. Needs bootstrap.sh to have run once.
set -euo pipefail
cd "$HOME"

for repo in nodrige esp32-c6-control; do
  if [ -d "$repo/.git" ]; then
    # Deploy-only clones: match GitHub exactly (a hand-copied hotfix on the Pi
    # would make a pull refuse). Ignored files (.env, data/, certs/) stay.
    git -C "$repo" fetch --quiet && git -C "$repo" reset --hard --quiet '@{u}'
  else
    git clone --quiet "https://github.com/codealchemist/$repo.git"
  fi
done

# The console is built on the Mac (too slow on a Zero) and copied in.
if [ -d "$HOME/nodrige-deploy/console-dist" ]; then
  rm -rf nodrige/web-console/dist
  mkdir -p nodrige/web-console
  cp -r "$HOME/nodrige-deploy/console-dist" nodrige/web-console/dist
fi

# Secrets and state: copied by deploy.sh the first time only; after that the
# Pi's copies are the real ones.
for f in core-server-poc/.env ble-gateway-agent/.env; do
  if [ ! -f "nodrige/$f" ] && [ -f "$HOME/nodrige-deploy/$f" ]; then
    install -m 600 "$HOME/nodrige-deploy/$f" "nodrige/$f"
  fi
done
if [ ! -d nodrige/core-server-poc/data ] && [ -d "$HOME/nodrige-deploy/data" ]; then
  cp -r "$HOME/nodrige-deploy/data" nodrige/core-server-poc/data
  chmod -R go-rwx nodrige/core-server-poc/data
fi

# Dependencies (the broker needs aedes, a dev dependency, so no --omit=dev).
# Only when the lockfile changed: on a Zero W this takes a while.
for dir in core-server-poc ble-gateway-agent; do
  stamp="nodrige/$dir/node_modules/.lock-stamp"
  if ! cmp -s "nodrige/$dir/package-lock.json" "$stamp" 2>/dev/null; then
    echo "== npm ci in $dir (slow on a Zero W)"
    (cd "nodrige/$dir" && npm ci --no-audit --no-fund --loglevel=error)
    cp "nodrige/$dir/package-lock.json" "$stamp"
  fi
done

mkdir -p "$HOME/.config/systemd/user"
# The service files deploy.sh just copied win over the repo's (they may be newer).
cp "$HOME/nodrige-deploy/"*.service "$HOME/.config/systemd/user/" 2>/dev/null || cp nodrige/deploy/pi/*.service "$HOME/.config/systemd/user/"
cp "$HOME/nodrige-deploy/"*.timer "$HOME/.config/systemd/user/" 2>/dev/null || cp nodrige/deploy/pi/*.timer "$HOME/.config/systemd/user/"
systemctl --user daemon-reload
systemctl --user enable --quiet nodrige-broker nodrige-core nodrige-gateway
systemctl --user enable --quiet --now nodrige-memlog.timer
systemctl --user restart nodrige-broker nodrige-core nodrige-gateway
sleep 5
systemctl --user --no-pager --lines=0 status nodrige-broker nodrige-core nodrige-gateway | grep -E "●|Active:"
