#!/usr/bin/env bash
# The only thing the GitHub Actions key may run on the server. sshd calls it
# as a forced command; the requested task arrives in SSH_ORIGINAL_COMMAND.
# Every task is a fixed, read-mostly action: no shell, no arbitrary commands.
#
#   status            containers and the app's health line
#   doctor            scripts/doctor.sh
#   logs [N]          last N lines of the app log (default 200, max 2000)
#   errors            error lines of the last 24 h from the app log
#   venues            every venue with its sync state (from the app itself)
#   sql <query>       one read-only SQL query against the KDS database
#   update [ref]      git pull main (or checkout of a tag / branch) and ./install.sh
#                     "update develop" puts the working branch on the server for testing
#   rollback          back to the version that ran before the last update (then "update main" returns)
#   restart           docker compose restart app
#   nginx-site <host> nginx server block for <host> → 127.0.0.1:KDS_PORT, certbot, reload
#   env-keys          which keys .env has (never the values)
#   venue <account> [json]  show a venue's settings; with JSON {settings, stations} apply them
#                     through the admin panel's own checks (src/cli/venue.mjs)
#   pos-upload        put the register app into Poster (as the platform page button does)
#   poster-secret     new Poster Application Secret from stdin into the platform settings
#   pins              who has a PIN that is not four digits (names only)
#   access [path]     web server requests for a path (default /auth/poster), last 100; no query strings, IPs masked
set -euo pipefail
cd "$(dirname "${BASH_SOURCE[0]}")/.."
read -r -a ARGS <<< "${SSH_ORIGINAL_COMMAND:-${*:-status}}"
TASK="${ARGS[0]:-status}"
PORT="$(grep '^KDS_PORT=' .env 2>/dev/null | cut -d= -f2-)"; PORT="${PORT:-8090}"
log() { printf '\n== %s ==\n' "$*"; }

case "$TASK" in
  status)
    docker compose ps --format 'table {{.Service}}\t{{.State}}\t{{.Health}}\t{{.RunningFor}}'
    log health; docker compose exec -T app wget -qO- http://127.0.0.1:3000/health || echo "app does not answer"
    log version; git log -1 --format='%h %ad %s' --date=short
    log disk; df -h / | tail -1
    ;;
  doctor) bash scripts/doctor.sh ;;
  logs)
    n="${ARGS[1]:-200}"; [[ "$n" =~ ^[0-9]+$ ]] || n=200; [ "$n" -le 2000 ] || n=2000
    docker compose logs --no-color --tail="$n" app
    ;;
  errors) docker compose logs --no-color --since 24h app 2>&1 | grep -iE 'error|warn|fail|\[sync|\[http\]' | tail -300 ;;
  venues)
    docker compose exec -T db psql -U kds -d kds -At -c "SET default_transaction_read_only = on;" -c "
      SELECT a.id, a.name, a.poster_account, a.active, (a.poster_token IS NOT NULL) AS token,
        (SELECT count(*) FROM devices d WHERE d.account_id = a.id AND d.active) AS devices,
        (SELECT max(last_seen_at) FROM devices d WHERE d.account_id = a.id) AS last_screen,
        (SELECT max(created_at) FROM tickets t WHERE t.account_id = a.id) AS last_order,
        (SELECT count(*) FROM sync_log l WHERE l.account_id = a.id AND l.level='error' AND l.at > now() - interval '1 day') AS errors_24h,
        (SELECT message FROM sync_log l WHERE l.account_id = a.id ORDER BY at DESC LIMIT 1) AS last_error
      FROM accounts a ORDER BY a.id" | column -t -s '|'
    ;;
  sql)
    q="${ARGS[*]:1}"; [ -n "$q" ] || { echo "sql: нужен запрос"; exit 2; }
    # Read-only for real: one SELECT, no psql meta-commands (\! runs a shell), no second
    # statement (RESET ROLE would hand the superuser back), executed by a login role that
    # can only read, inside a read-only transaction.
    case "$q" in *\\*|*\;*) echo "sql: без ; и \\"; exit 2 ;; esac
    case "$(printf '%s' "$q" | tr '[:upper:]' '[:lower:]' | sed 's/^[[:space:]]*//')" in select*|with*) ;; *) echo "sql: только SELECT"; exit 2 ;; esac
    docker compose exec -T db psql -U kds -d kds -q -c "DO \$\$ BEGIN IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'kds_ro') THEN CREATE ROLE kds_ro NOLOGIN; END IF; END \$\$;" \
      -c "ALTER ROLE kds_ro SET default_transaction_read_only = on; ALTER ROLE kds_ro SET statement_timeout = '20s';" \
      -c "GRANT USAGE ON SCHEMA public TO kds_ro; GRANT SELECT ON ALL TABLES IN SCHEMA public TO kds_ro;" >/dev/null
    printf '%s\n' "$q" | docker compose exec -T db psql -U kds -d kds -v ON_ERROR_STOP=1 --single-transaction -c "SET ROLE kds_ro;" -c "SET default_transaction_read_only = on;" -f -
    ;;
  update)
    ref="${ARGS[1]:-}"
    git fetch -q --tags origin
    if [ -z "$ref" ] || [ "$ref" = main ]; then git checkout -q main && git pull -q --ff-only origin main
    elif git show-ref -q --verify "refs/remotes/origin/$ref"; then git checkout -q --detach "origin/$ref"   # a branch: its newest commit
    else git checkout -q --detach "$ref"; fi                                                                  # a tag or a commit
    log "now at $(git log -1 --format='%h %s')"
    ./install.sh
    ;;
  rollback)
    # back to where the checkout stood before the last update (git's own reflog), then install
    prev="$(git rev-parse --verify -q 'HEAD@{1}' || true)"
    [ -n "$prev" ] || { echo "rollback: нет предыдущей версии в reflog"; exit 2; }
    log "rolling back $(git log -1 --format='%h %s') → $(git log -1 --format='%h %s' "$prev")"
    git checkout -q --detach "$prev"
    ./install.sh
    ;;
  venue)
    acc="${ARGS[1]:-}"; [[ "$acc" =~ ^[a-z0-9][a-z0-9._-]{0,62}$ ]] || { echo "venue: укажите аккаунт Poster"; exit 2; }
    json="${ARGS[*]:2}"
    if [ -z "$json" ]; then docker compose exec -T app node src/cli/venue.mjs show "$acc"
    else printf '%s' "$json" | docker compose exec -T app node src/cli/venue.mjs config "$acc"; fi
    ;;
  pos-upload) docker compose exec -T app node src/cli/venue.mjs pos-upload ;;
  poster-secret) docker compose exec -T app node src/cli/venue.mjs poster-secret ;;
  pins) docker compose exec -T app node src/cli/venue.mjs pins ;;
  access)
    pat="${ARGS[1]:-/auth/poster}"; [[ "$pat" =~ ^[A-Za-z0-9/_.-]{1,80}$ ]] || { echo "access: путь из букв, цифр и / _ . -"; exit 2; }
    # Codes and tokens never leave the server: query strings and the code in /manage/<code> or /manage<code> and pickup-screen tokens are cut, IPs masked.
    { zcat -f /var/log/nginx/access.log.2.gz 2>/dev/null; cat /var/log/nginx/access.log.1 /var/log/nginx/access.log 2>/dev/null; } \
      | grep -F -- "$pat" | sed -E 's/^([0-9]+\.[0-9]+\.[0-9]+)\.[0-9]+/\1.x/; s/\?[^ "]*/?…/g; s#/manage/?[^ "?]+#/manage<code>#g; s#/(api/pickup|pickup)/[^ "?]+#/\1/<token>#g' | tail -100
    ;;
  restart) docker compose restart app && sleep 5 && docker compose ps app ;;
  nginx-site)
    host="${ARGS[1]:-}"; [[ "$host" =~ ^[a-z0-9.-]+$ ]] || { echo "nginx-site: укажите домен"; exit 2; }
    f="/etc/nginx/sites-available/$host"
    if [ ! -f "$f" ]; then
      cat > "$f" <<CONF
server {
    listen 80;
    server_name $host;
    location / {
        proxy_pass http://127.0.0.1:$PORT;
        proxy_http_version 1.1;
        proxy_set_header Upgrade \$http_upgrade;
        proxy_set_header Connection "upgrade";
        proxy_set_header Host \$host;
        proxy_set_header X-Forwarded-Proto \$scheme;
        proxy_set_header X-Forwarded-For \$remote_addr;
        proxy_read_timeout 3600;
    }
}
CONF
      ln -sf "$f" "/etc/nginx/sites-enabled/$host"
    fi
    nginx -t && systemctl reload nginx
    if ! grep -q 'listen 443' "$f"; then
      command -v certbot >/dev/null || { apt-get update -qq && apt-get install -y -qq certbot python3-certbot-nginx; }
      certbot --nginx -d "$host" --redirect --non-interactive --agree-tos --register-unsafely-without-email || echo "certbot не смог: проверьте DNS $host"
    fi
    curl -s --max-time 10 "https://$host/health" || echo "health не отвечает"
    ;;
  env-keys) cut -d= -f1 .env | grep -v '^#' | grep . ;;
  *) echo "Неизвестная задача: $TASK"; exit 2 ;;
esac
