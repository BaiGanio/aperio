#!/usr/bin/env bash
set -euo pipefail

if [ "$(id -u)" -ne 0 ]; then
  echo "Run this with sudo." >&2
  exit 1
fi

here="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
user=aperio-hook
config=/etc/aperio-webhook.json

if ! command -v webhook >/dev/null; then
  apt-get update
  apt-get install -y webhook
fi

id "$user" >/dev/null 2>&1 || useradd --system --no-create-home --shell /usr/sbin/nologin "$user"

install -o root -g root -m 755 "$here/aperio-watch-deploy.sh" /usr/local/bin/aperio-deploy

rule="$(mktemp)"
trap 'rm -f "$rule"' EXIT
printf '%s ALL=(root) NOPASSWD: /usr/local/bin/aperio-deploy ""\n' "$user" >"$rule"
visudo -cf "$rule" >/dev/null
install -o root -g root -m 440 "$rule" /etc/sudoers.d/aperio-hook

secret=""
if [ -f "$config" ]; then secret="$(sed -n 's/.*"secret": "\(.*\)".*/\1/p' "$config")"; fi
if [ -z "$secret" ]; then secret="$(openssl rand -hex 32)"; fi
(umask 077 && sed "s/CHANGE_ME/$secret/" "$here/aperio-webhook.conf" >"$config")
chown root:"$user" "$config"
chmod 640 "$config"

install -o root -g root -m 644 "$here/aperio-webhook.service" /etc/systemd/system/aperio-webhook.service
systemctl daemon-reload
systemctl enable aperio-webhook
systemctl restart aperio-webhook

echo
echo "The webhook runs. Its secret, for GitHub only:"
sed -n 's/.*"secret": "\(.*\)".*/\1/p' "$config"
