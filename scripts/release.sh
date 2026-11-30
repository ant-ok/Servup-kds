#!/usr/bin/env bash
# Cuts a release from main: bumps the version, tags v<version>, pushes the tag.
# The tag starts deploy.yml (tests → server update → health check).
#   scripts/release.sh 1.0.0-beta.5
set -euo pipefail
cd "$(dirname "${BASH_SOURCE[0]}")/.."
V="${1:?версия, например 1.0.0-beta.5}"
[[ "$V" =~ ^[0-9]+\.[0-9]+\.[0-9]+(-[0-9A-Za-z.]+)?$ ]] || { echo "Версия вида 1.2.3 или 1.2.3-beta.4"; exit 1; }
[ "$(git branch --show-current)" = main ] || { echo "Выпуск делается из main (сейчас $(git branch --show-current))"; exit 1; }
[ -z "$(git status --porcelain)" ] || { echo "Есть незакоммиченные изменения"; exit 1; }
git pull -q --ff-only origin main
grep -q "^## $V " CHANGELOG.md || { echo "В CHANGELOG.md нет раздела «## $V — …»"; exit 1; }
npm version "$V" --no-git-tag-version --allow-same-version >/dev/null
git add package.json package-lock.json
git commit -q -m "Release $V" || true
git tag -a "v$V" -m "Release $V"
git push origin main "v$V"
echo "✓ Тег v$V отправлен: deploy.yml обновит сервер. Следить: gh run list --workflow deploy.yml"
