#!/usr/bin/env bash
# One short command to type by hand (the Hetzner web console pastes badly):
#   curl -fsSL https://raw.githubusercontent.com/ant-ok/servup-kds/main/get.sh | bash
# Asks the questions on screen, then runs install.sh. Safe to run again: updates in place.
set -euo pipefail
DIR=/opt/kds
if [ "$(id -u)" -ne 0 ]; then echo "Запустите под root (или через sudo)"; exit 1; fi
command -v git >/dev/null || { apt-get update -qq && apt-get install -y -qq git; }
if [ -d "$DIR/.git" ]; then
  echo "→ Обновляю код в $DIR"; git -C "$DIR" pull -q --ff-only
else
  echo "→ Скачиваю код в $DIR"; git clone -q https://github.com/ant-ok/servup-kds "$DIR"
fi
cd "$DIR"
# Questions only on the first run; afterwards .env keeps the answers.
if [ ! -f .env ]; then
  exec < /dev/tty
  read -r -p "Домен для KDS (например kds.servup.uk; Enter — временный адрес): " DOMAIN
  read -r -p "Имя аккаунта Poster (то, что перед .joinposter.com): " POSTER_ACCOUNT
  read -r -s -p "Токен Poster (Доступ → Интеграция; ввод не показывается): " POSTER_TOKEN; echo
  read -r -p "Тип заведения: bar, restaurant или fastfood [fastfood]: " VENUE_TYPE
  export DOMAIN POSTER_ACCOUNT POSTER_TOKEN VENUE_TYPE="${VENUE_TYPE:-fastfood}"
fi
chmod +x install.sh scripts/*.sh
exec ./install.sh
