#!/usr/bin/env bash
# Run a server task from a developer machine through GitHub Actions and print its output:
#   scripts/ops.sh status
#   scripts/ops.sh logs 300
#   scripts/ops.sh sql "select id, name from accounts"
# Needs `gh` signed in to the repository. The server side is scripts/remote.sh.
set -euo pipefail
REPO="${REPO:-ant-ok/servup-kds}"
TASK="${1:?task}"; shift || true
ARG="${*:-}"
before="$(date -u +%Y-%m-%dT%H:%M:%SZ)"
gh api -X POST "repos/$REPO/actions/workflows/ops.yml/dispatches" -f ref=main -f "inputs[task]=$TASK" -f "inputs[arg]=$ARG" >/dev/null
for _ in $(seq 1 60); do
  id="$(gh api "repos/$REPO/actions/workflows/ops.yml/runs?created=>=$before&per_page=1" --jq '.workflow_runs[0].id // empty')"
  [ -n "$id" ] && break; sleep 3
done
[ -n "${id:-}" ] || { echo "run did not start"; exit 1; }
for _ in $(seq 1 200); do
  st="$(gh api "repos/$REPO/actions/runs/$id" --jq '.status')"
  [ "$st" = completed ] && break; sleep 5
done
gh run view "$id" -R "$REPO" --log 2>/dev/null | sed -n "/$TASK/,\$p" | sed 's/^[^\t]*\t[^\t]*\t//' | grep -v '^##\[' | sed 's/^[0-9T:.-]*Z //'
echo; echo "conclusion: $(gh api "repos/$REPO/actions/runs/$id" --jq '.conclusion')  run: https://github.com/$REPO/actions/runs/$id"
