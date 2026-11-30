#!/usr/bin/env bash
# Run once on the server, as root. Creates a key that GitHub Actions uses to
# reach this server, limited by sshd to scripts/remote.sh (no shell, no other
# commands). Prints what to put into the GitHub repository settings.
set -euo pipefail
cd "$(dirname "${BASH_SOURCE[0]}")/.."
DIR="$(pwd)"
KEY=/root/.ssh/kds_actions
mkdir -p /root/.ssh && chmod 700 /root/.ssh
if [ ! -f "$KEY" ]; then ssh-keygen -q -t ed25519 -N "" -C "kds-actions" -f "$KEY"; fi
PUB="$(cat "$KEY.pub")"
LINE="restrict,command=\"/bin/bash $DIR/scripts/remote.sh\" $PUB"
grep -qF "$PUB" /root/.ssh/authorized_keys 2>/dev/null || echo "$LINE" >> /root/.ssh/authorized_keys
chmod 600 /root/.ssh/authorized_keys
chmod +x scripts/remote.sh
IP="$(curl -fsS --max-time 5 https://api.ipify.org || hostname -I | awk '{print $1}')"
echo
echo "Готово. В GitHub: репозиторий → Settings → Secrets and variables → Actions:"
echo
echo "  Variable  DEPLOY_HOST = $IP"
echo "  Variable  DEPLOY_URL  = $(grep '^PUBLIC_URL=' .env | cut -d= -f2-)"
echo "  Secret    DEPLOY_SSH_KEY = (скопируйте целиком, со строками BEGIN и END):"
echo
cat "$KEY"
echo
echo "Ключ умеет только задачи из scripts/remote.sh (status, doctor, logs, update, …). Отозвать: удалить строку kds-actions из /root/.ssh/authorized_keys."
