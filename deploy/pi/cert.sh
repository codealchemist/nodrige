#!/usr/bin/env bash
# From your computer: gives the Pi's Core an HTTPS certificate issued by a CA
# that lives on this computer, not on the Pi.
#   deploy/pi/cert.sh bert@nodrige.local
#
# The first run creates the CA in ~/.nodrige/ca (NODRIGE_CA_DIR to change):
# ca-cert.pem, to trust on your devices, and ca-key.pem, which never leaves
# this computer. The CA is limited to local names (localhost, *.local and
# private IPs), so even its key can't vouch for a public website.
#
# Each run issues a server certificate for <pi hostname>.local, localhost
# and the Pi's private IPs (397 days, the longest Apple accepts), copies
# only that key and certificate and the CA certificate to the Pi, removes a
# CA key the Core may have made there, and restarts the Core. Run it again
# within a year, or when the Pi gets a new name.
set -euo pipefail
host="${1:?usage: cert.sh user@host}"
dir="${NODRIGE_CA_DIR:-$HOME/.nodrige/ca}"
certs='~/nodrige/core-server-poc/certs'
# Keep in sync with CA_NAME_CONSTRAINTS in core-server-poc/src/devCert.js.
constraints="critical,permitted;DNS:localhost,permitted;DNS:local,permitted;IP:127.0.0.0/255.0.0.0,permitted;IP:10.0.0.0/255.0.0.0,permitted;IP:172.16.0.0/255.240.0.0,permitted;IP:192.168.0.0/255.255.0.0"

mkdir -p "$dir"
chmod 700 "$dir"
if [ ! -f "$dir/ca-key.pem" ]; then
  name="nodrige local CA ($(hostname -s))"
  echo "== creating the CA \"$name\" in $dir"
  openssl req -x509 -newkey rsa:2048 -nodes -keyout "$dir/ca-key.pem" -out "$dir/ca-cert.pem" -days 3650 \
    -subj "/CN=$name/O=nodrige" \
    -addext "basicConstraints=critical,CA:TRUE,pathlen:0" \
    -addext "keyUsage=critical,keyCertSign,cRLSign" \
    -addext "nameConstraints=$constraints" 2>/dev/null
  chmod 600 "$dir/ca-key.pem"
  new_ca=1
fi

echo "== asking $host for its name and addresses"
pihost="$(ssh "$host" hostname)"
ips="$(ssh "$host" hostname -I | tr ' ' '\n' | grep -E '^(10\.|192\.168\.|172\.(1[6-9]|2[0-9]|3[01])\.)' || true)"
san="DNS:localhost,DNS:$pihost.local,IP:127.0.0.1"
for ip in $ips; do san="$san,IP:$ip"; done
echo "   $san"

work="$(mktemp -d)"
trap 'rm -rf "$work"' EXIT
openssl req -new -newkey rsa:2048 -nodes -keyout "$work/dev-key.pem" -out "$work/dev.csr" -subj "/CN=$pihost.local" 2>/dev/null
printf '%s\n' "basicConstraints=critical,CA:FALSE" "keyUsage=critical,digitalSignature,keyEncipherment" \
  "extendedKeyUsage=serverAuth" "subjectAltName=$san" > "$work/dev.ext"
openssl x509 -req -in "$work/dev.csr" -CA "$dir/ca-cert.pem" -CAkey "$dir/ca-key.pem" \
  -CAserial "$dir/ca-cert.srl" -CAcreateserial -out "$work/leaf.pem" -days 397 -sha256 -extfile "$work/dev.ext" 2>/dev/null
cat "$work/leaf.pem" "$dir/ca-cert.pem" > "$work/dev-cert.pem"  # full chain: the gateway trusts the CA through it
cp "$dir/ca-cert.pem" "$work/ca-cert.pem"
openssl verify -CAfile "$dir/ca-cert.pem" "$work/leaf.pem" >/dev/null

echo "== installing it on $host"
COPYFILE_DISABLE=1 tar --no-xattrs -C "$work" -czf - dev-key.pem dev-cert.pem ca-cert.pem | ssh "$host" "
  set -e
  mkdir -p $certs && chmod 700 $certs && cd $certs
  for f in ca-key.pem ca-cert.srl dev-cert.json; do [ -f \$f ] && (shred -u \$f 2>/dev/null || rm -f \$f); done
  umask 077 && tar -xzf -
  systemctl --user restart nodrige-core"

echo "Done: https://$pihost.local:7000/console/ (the Core takes a minute to start on a Zero)."
echo "CA fingerprint (compare it on a new device): $(openssl x509 -in "$dir/ca-cert.pem" -noout -fingerprint -sha256 | cut -d= -f2)"
if [ "${new_ca:-}" ]; then
  echo "New CA: trust it on this Mac (asks for your password):"
  echo "  sudo security add-trusted-cert -d -r trustRoot -k /Library/Keychains/System.keychain \"$dir/ca-cert.pem\""
fi
