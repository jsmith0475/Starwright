#!/bin/bash
# Builds the app with check.swift in it, flies a rocket, quits in flight and comes back. It opens a window for about a
# minute. Pictures of every step are in tests/out/mac.
#   desktop/mac/test.sh
# Exit code: 0 when everything passed, 1 otherwise.
set -euo pipefail
cd "$(dirname "$0")/../.."
export CHECK_OUT="$PWD/tests/out/mac"
ID=io.github.jsmith0475.starwright.check
rm -rf "$CHECK_OUT"
mkdir -p "$CHECK_OUT"
CHECK=1 OUT="$CHECK_OUT" BUNDLE_ID=$ID desktop/mac/build.sh

# Start from nothing. Only the check app keeps anything under this identifier.
rm -rf "${HOME:?}/Library/WebKit/$ID" "${HOME:?}/Library/Caches/$ID"
defaults delete $ID >/dev/null 2>&1 || true

bad=0
for run in play resume; do
  echo "$run"
  rm -f "$CHECK_OUT/problems"
  CHECK=$run "$CHECK_OUT/Starwright.app/Contents/MacOS/Starwright" 2>"$CHECK_OUT/$run.log" || bad=1
  if [ "$(cat "$CHECK_OUT/problems" 2>/dev/null)" != 0 ]; then bad=1; fi
  if grep "Not in the app" "$CHECK_OUT/$run.log"; then bad=1; fi
done
if [ $bad = 0 ]; then echo "All good."; else echo "Something is wrong, see above."; fi
exit $bad
