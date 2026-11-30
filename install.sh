#!/usr/bin/env bash
# Install or update KDS on a fresh Ubuntu/Debian machine.
#
#   Cloud server with your domain:     sudo DOMAIN=kds.example.com ./install.sh
#   Cloud server, temporary domain:    sudo ./install.sh            → https://<ip>.sslip.io
#   Mini-PC inside the venue (LAN):    sudo MODE=local ./install.sh → http://<lan-ip>/
#   Shared server, ports 80/443 taken: sudo MODE=proxy DOMAIN=kds.example.com ./install.sh
#        KDS listens on 127.0.0.1:8090 (KDS_PORT) for the proxy that is already there;
#        detected by itself when something else holds port 80 or 443.
#
# First venue in the same command (all optional):
#   sudo POSTER_TOKEN=… POSTER_ACCOUNT=myburger VENUE_TYPE=fastfood ./install.sh
#
# Run it again any time to update: data and secrets are kept.
set -euo pipefail

MODE="${MODE:-}"
DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
cd "$DIR"

say() { printf '\n\033[1m→ %s\033[0m\n' "$*"; }
setenv() { # setenv KEY VALUE: replace or append in .env (the value may hold #, & or \)
  local v; v="$(printf '%s' "$2" | sed -e 's/[\\&#]/\\&/g')"
  if grep -q "^$1=" .env; then sed -i "s#^$1=.*#$1=$v#" .env; else printf '%s=%s\n' "$1" "$2" >> .env; fi
}
getenv() { [ -f .env ] && grep "^$1=" .env | head -1 | cut -d= -f2- || true; }

if [ "$(id -u)" -ne 0 ]; then echo "Запустите через sudo"; exit 1; fi

if ! command -v docker >/dev/null; then
  say "Устанавливаю Docker"
  curl -fsSL https://get.docker.com | sh
fi
systemctl enable --now docker >/dev/null 2>&1 || true

# Correct time matters: timers, reports and certificates depend on it.
timedatectl set-ntp true >/dev/null 2>&1 || true

# Pick the address. A re-run without DOMAIN/MODE keeps what was chosen at install
# time, so an update never re-points a venue to a temporary sslip.io name.
if [ -z "$MODE" ]; then
  MODE="$(getenv MODE)"
  [ -n "$MODE" ] || case "$(getenv PUBLIC_URL)" in http://*) MODE=local ;; *) MODE=cloud ;; esac
fi
if [ "$MODE" != "local" ] && [ -z "${DOMAIN:-}" ]; then DOMAIN="$(getenv DOMAIN)"; fi
KDS_PORT="${KDS_PORT:-$(getenv KDS_PORT)}"; KDS_PORT="${KDS_PORT:-8090}"

# Someone else on 80/443 (another Caddy, nginx) and it is not our own Caddy:
# do not fight for the ports, sit behind that proxy instead.
port_taken() { ss -ltnH "sport = :$1" 2>/dev/null | grep -q . ; }
our_caddy() { docker compose ps -q caddy 2>/dev/null | grep -q . ; }
if [ "$MODE" != "proxy" ] && ! our_caddy && { port_taken 80 || port_taken 443; }; then
  say "Порты 80/443 уже заняты другим сервисом: ставлю KDS за существующим прокси (MODE=proxy)"
  MODE=proxy
fi

if [ "$MODE" = "proxy" ]; then
  if [ -n "${DOMAIN:-}" ]; then URL="https://${DOMAIN}"; else URL="http://127.0.0.1:${KDS_PORT}"; fi
elif [ "$MODE" = "local" ]; then
  LAN_IP="$(hostname -I | awk '{print $1}')"
  DOMAIN=""
  URL="http://${LAN_IP}"
elif [ -z "${DOMAIN:-}" ]; then
  PUBLIC_IP="$(curl -fsS --max-time 10 https://api.ipify.org || curl -fsS --max-time 10 https://ifconfig.me)"
  # Temporary domain: <ip>.sslip.io resolves to this server, so a real HTTPS
  # certificate can be issued without buying a domain. Replace it later.
  DOMAIN="${PUBLIC_IP//./-}.sslip.io"
  URL="https://${DOMAIN}"
else
  URL="https://${DOMAIN}"
fi

if [ ! -f .env ]; then
  say "Создаю .env со случайными секретами"
  rand() { openssl rand -hex 24; }
  cp .env.example .env
  setenv APP_SECRET "$(rand)"
  setenv DB_PASSWORD "$(rand)"
  PLATFORM_PASSWORD="$(openssl rand -base64 12 | tr -d '/+=')"
  setenv PLATFORM_PASSWORD "$PLATFORM_PASSWORD"
  NEW_INSTALL=1
fi
setenv PUBLIC_URL "$URL"
setenv DOMAIN "$DOMAIN"
setenv MODE "$MODE"
setenv KDS_PORT "$KDS_PORT"
# Values given on the command line go into .env; nothing is erased if omitted.
for KEY in POSTER_TOKEN POSTER_ACCOUNT VENUE_TYPE ADMIN_PASSWORD TELEGRAM_BOT_TOKEN; do
  if [ -n "${!KEY:-}" ]; then setenv "$KEY" "${!KEY}"; fi
done
if grep -q '^POSTER_TOKEN=.' .env && ! grep -q '^ADMIN_PASSWORD=.' .env; then
  ADMIN_PASSWORD="$(openssl rand -base64 9 | tr -d '/+=')"
  setenv ADMIN_PASSWORD "$ADMIN_PASSWORD"
  NEW_ADMIN=1
fi
chmod 600 .env

mkdir -p backups
say "Собираю и запускаю"
COMPOSE=(docker compose --env-file .env)
[ "$MODE" = "proxy" ] && COMPOSE+=(-f docker-compose.yml -f docker-compose.proxy.yml)
"${COMPOSE[@]}" up -d --build --remove-orphans

say "Жду, пока система поднимется"
for _ in $(seq 1 60); do
  if docker compose exec -T app wget -qO- http://127.0.0.1:3000/health >/dev/null 2>&1; then OK=1; break; fi
  sleep 2
done

echo
if [ "${OK:-}" = 1 ]; then echo "✓ Работает: $URL"; else echo "⚠ Не дождался ответа. Проверьте: ./scripts/doctor.sh"; fi
echo "  Экран:      $URL/kds/"
echo "  Админка:    $URL/admin/"
echo "  Платформа:  $URL/platform/"
[ -n "${NEW_INSTALL:-}" ] && echo "  Пароль платформы: $PLATFORM_PASSWORD  (сохраните, он есть в $DIR/.env)"
if [ -n "${NEW_ADMIN:-}" ]; then
  LOGIN="$(grep '^POSTER_ACCOUNT=' .env | cut -d= -f2-)"
  echo "  Вход в админку: заведение «${LOGIN:-1}», пароль $ADMIN_PASSWORD"
fi
echo "  Токены Poster и Telegram впишите в $DIR/.env и выполните: sudo ./install.sh"
if [ "$MODE" = "local" ]; then
  echo "  Локальный режим: планшеты должны быть в той же сети. Закрепите за сервером IP ${LAN_IP} в роутере."
fi
if [ "$MODE" = "proxy" ]; then
  echo
  echo "  KDS слушает 127.0.0.1:${KDS_PORT} и ждёт прокси, который уже стоит на этом сервере."
  [ -n "${DOMAIN:-}" ] || echo "  ⚠ DOMAIN не задан: перезапустите с DOMAIN=kds.example.com, иначе ссылки для экранов будут локальными."
  echo "  Добавьте в его конфигурацию (имя ${DOMAIN:-kds.example.com}):"
  echo "    Caddy:  ${DOMAIN:-kds.example.com} { reverse_proxy 127.0.0.1:${KDS_PORT} }"
  echo "            (Caddy в Docker: reverse_proxy host.docker.internal:${KDS_PORT} и extra_hosts: host.docker.internal:host-gateway)"
  echo "    nginx:  location / { proxy_pass http://127.0.0.1:${KDS_PORT}; proxy_http_version 1.1; proxy_set_header Upgrade \$http_upgrade; proxy_set_header Connection \"upgrade\"; proxy_set_header Host \$host; proxy_set_header X-Forwarded-Proto https; proxy_set_header X-Forwarded-For \$remote_addr; }"
  echo "  Экраны держат WebSocket, поэтому заголовки Upgrade/Connection обязательны."
fi
