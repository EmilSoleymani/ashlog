#!/usr/bin/env bash
# Stop hook (ADR 0013): before Claude ends a turn, run the fast checks
# (Biome, typecheck, Vitest). On failure, block the stop and hand Claude the
# output so it fixes the problem. Blocks at most 3 times per session, so a
# check Claude cannot fix does not trap it; PR CI still catches what is left.
set -uo pipefail

input=$(cat)
session=$(printf '%s' "$input" | jq -r '.session_id // "unknown"' 2>/dev/null || echo unknown)
cd "${CLAUDE_PROJECT_DIR:-$(git rev-parse --show-toplevel)}" || exit 0

# Nothing changed against main (a run that found no work): skip.
base=$(git merge-base HEAD origin/main 2>/dev/null || true)
if [ -n "$base" ] && git diff --quiet "$base" && [ -z "$(git ls-files --others --exclude-standard)" ]; then
  exit 0
fi

if [ ! -d node_modules ]; then
  pnpm install --frozen-lockfile >/dev/null 2>&1 || true
fi

out=$( { pnpm -s lint && pnpm -s typecheck && pnpm -s test; } 2>&1 )
if [ $? -eq 0 ]; then
  rm -f "/tmp/ashlog-stop-hook-$session"
  exit 0
fi

counter="/tmp/ashlog-stop-hook-$session"
count=$(( $(cat "$counter" 2>/dev/null || echo 0) + 1 ))
echo "$count" > "$counter"
if [ "$count" -gt 3 ]; then
  echo "Fast checks still fail after 3 attempts; letting the turn end. Say so in the PR or task log." >&2
  exit 0
fi

{
  echo "Fast checks failed (pnpm lint / typecheck / test). Fix them before finishing:"
  printf '%s\n' "$out" | tail -n 80
} >&2
exit 2
