#!/usr/bin/env bash
# Mocked tests for run.sh's handling of the Sprites HTTP exec response.
# A fake curl writes a canned framed body; the fallback is never reached with
# credentials, so nothing touches a database or pays for embeddings.
# Run: bash scripts/gbrain-maintenance/test_run.sh
set -u
here="$(cd "$(dirname "$0")" && pwd)"
tmp="$(mktemp -d)"
trap 'rm -rf "$tmp"' EXIT

cat >"$tmp/curl" <<'EOF'
#!/usr/bin/env bash
# The wake probe (cmd=true) prints PROBE_CODES as its HTTP status: one code
# per call, the last one repeating (default 200, awake at once). 000 stands
# for a network failure, so curl exits 7 as well.
if printf '%s\n' "$@" | grep -qx 'cmd=true'; then
  n=$(cat "$PROBE_COUNT" 2>/dev/null || echo 0); n=$((n + 1)); echo "$n" >"$PROBE_COUNT"
  read -ra codes <<<"${PROBE_CODES:-200}"
  i=$((n - 1)); [ "$i" -ge "${#codes[@]}" ] && i=$((${#codes[@]} - 1))
  printf '%s' "${codes[$i]}"
  [ "${codes[$i]}" = 000 ] && exit 7
  exit 0
fi
printf '%s\n' "$@" >"$ARGV_FILE"
# Log, for every real exec, how many wake probes had been sent before it.
{ cat "$PROBE_COUNT" 2>/dev/null || echo 0; } >>"${DISPATCH_LOG:-/dev/null}"
while [ $# -gt 0 ]; do
  if [ "$1" = -o ]; then printf "$BODY" >"$2"; shift; fi
  shift
done
exit "${CURL_RC:-0}"
EOF
chmod +x "$tmp/curl"

fail=0
# expect: "sprite" (exit 0, no fallback), "fallback" (fallback entered) or
# "skipped" (exit 3: the sprite may still be running, so no fallback)
check() {
  local name="$1" body="$2" curl_rc="$3" expect="$4" probe_codes="${5:-200}" out code got
  rm -f "$tmp/probes"; : >"$tmp/dispatch"
  out=$(env -u GBRAIN_DATABASE_URL -u OPENAI_API_KEY PATH="$tmp:$PATH" \
    SPRITES_TOKEN=test BODY="$body" CURL_RC="$curl_rc" ARGV_FILE="$tmp/argv" \
    PROBE_CODES="$probe_codes" PROBE_COUNT="$tmp/probes" DISPATCH_LOG="$tmp/dispatch" \
    SPRITE_WAKE_INTERVAL="${WAKE_INTERVAL:-1}" SPRITE_WAKE_MAX_SECS="${WAKE_MAX:-5}" \
    bash "$here/run.sh" 2>&1)
  code=$?
  if grep -q 'running the fallback here' <<<"$out"; then got=fallback
  elif [ "$code" = 0 ]; then got=sprite
  elif [ "$code" = 3 ]; then got=skipped
  else got="exit $code"; fi
  if [ "$got" = "$expect" ]; then echo "ok   $name"
  else echo "FAIL $name: expected $expect, got $got"; echo "$out" | sed 's/^/     /'; fail=1; fi
}

check "success"                    '\001hi\n\001EXIT=0\n\003\000'      0  sprite
check "lock held (marker 75, 0)"   '\001EXIT=75\n\003\000'             0  sprite
check "marker 0, process exit 1"   '\001EXIT=0\n\003\001'              0  fallback
check "marker 1, process exit 1"   '\001EXIT=1\n\003\001'              0  fallback
check "marker 75, process exit 75" '\001EXIT=75\n\003\113'             0  fallback
check "no exit frame (cut short)"  '\001EXIT=0\n'                      0  skipped
check "no marker"                  '\001done\n\003\000'                0  fallback
check "stderr after marker"        '\001EXIT=0\n\002warn\n\003\000'    0  sprite
check "request failed (HTTP 401)"  '{"error":"authentication failed"}' 22 fallback
check "connect failed"             ''                                  7  fallback
check "timeout mid-run"            '\001working\n'                     28 skipped
check "connection dropped mid-run" '\001working\n'                     56 skipped
check "empty 200 body"             ''                                  0  skipped
# Cold boot: the probe gets 503s (or a network failure) before the sprite answers.
check "wakes after 3 failed probes" '\001EXIT=0\n\003\000'      0  sprite   "503 000 503 200"
# All three failures must be retried, and the real exec sent once, after the 4th.
if [ "$(cat "$tmp/probes")" = 4 ] && [ "$(paste -sd' ' "$tmp/dispatch")" = 4 ]; then
  echo "ok   real exec sent once, only after the 4th probe answered 200"
else echo "FAIL probes=$(cat "$tmp/probes"), real execs after probe(s): [$(paste -sd' ' "$tmp/dispatch")]"; fail=1; fi
# A zero budget still sends exactly one probe, then falls back without the real exec.
WAKE_MAX=0 check "never wakes"     '\001EXIT=0\n\003\000'      0  fallback "503"
if [ "$(cat "$tmp/probes")" = 1 ] && [ ! -s "$tmp/dispatch" ]; then echo "ok   zero budget: one probe, no real exec"
else echo "FAIL zero budget: probes=$(cat "$tmp/probes"), real execs=[$(paste -sd' ' "$tmp/dispatch")]"; fail=1; fi
# No probe starts after the deadline: a sleep that uses up the budget ends the
# wait, even if the sprite would have answered the next probe.
WAKE_MAX=2 WAKE_INTERVAL=30 check "no probe after the deadline" '\001EXIT=0\n\003\000' 0 fallback "503 200"
if [ "$(cat "$tmp/probes")" = 1 ] && [ ! -s "$tmp/dispatch" ]; then echo "ok   deadline: one probe, no real exec"
else echo "FAIL deadline: probes=$(cat "$tmp/probes"), real execs=[$(paste -sd' ' "$tmp/dispatch")]"; fail=1; fi
# A bad token or wrong sprite is not retried: one probe, then the fallback.
check "bad token (probe 401)"      '\001EXIT=0\n\003\000'      0  fallback "401 200"
if [ "$(cat "$tmp/probes")" = 1 ] && [ ! -s "$tmp/dispatch" ]; then echo "ok   401 probed once, no real exec"
else echo "FAIL 401 probed $(cat "$tmp/probes") times, real execs=[$(paste -sd' ' "$tmp/dispatch")]"; fail=1; fi
# The deadline is a hard bound: a wait that would reach it is skipped and the
# fallback starts at once.
t0=$(date +%s)
out=$(env -u GBRAIN_DATABASE_URL -u OPENAI_API_KEY PATH="$tmp:$PATH" \
  SPRITES_TOKEN=test BODY='\001EXIT=0\n\003\000' ARGV_FILE="$tmp/argv" \
  PROBE_CODES=503 PROBE_COUNT="$tmp/probes" SPRITE_WAKE_INTERVAL=30 \
  SPRITE_WAKE_MAX_SECS=2 timeout 20 bash "$here/run.sh" 2>&1)
t=$(($(date +%s) - t0))
if [ "$t" -le 1 ] && grep -q 'running the fallback here' <<<"$out"; then
  echo "ok   no wasted wait before the deadline (${t}s)"
else echo "FAIL deadline not a hard bound (${t}s)"; echo "$out" | head -5 | sed "s/^/     /"; fail=1; fi
# Bad timing overrides: no probe is sent and the fallback runs at once.
for bad in "SPRITE_WAKE_MAX_SECS=7m" "SPRITE_WAKE_INTERVAL=abc" "SPRITE_WAKE_MAX_SECS=1.5" "SPRITE_WAKE_INTERVAL=-5" \
  "SPRITE_WAKE_MAX_SECS=1:2" "SPRITE_WAKE_INTERVAL=1:2" "SPRITE_WAKE_INTERVAL=0" "SPRITE_WAKE_INTERVAL=00" "SPRITE_WAKE_MAX_SECS=08" \
  "SPRITE_WAKE_MAX_SECS=86401" "SPRITE_WAKE_INTERVAL=3601" "SPRITE_WAKE_MAX_SECS=18446744073709551615" "SPRITE_WAKE_INTERVAL=18446744073709551615"; do
  rm -f "$tmp/probes"
  out=$(env -u GBRAIN_DATABASE_URL -u OPENAI_API_KEY PATH="$tmp:$PATH" \
    SPRITES_TOKEN=test BODY='\001EXIT=0\n\003\000' ARGV_FILE="$tmp/argv" \
    PROBE_CODES=503 PROBE_COUNT="$tmp/probes" SPRITE_WAKE_INTERVAL=1 \
    SPRITE_WAKE_MAX_SECS=5 "$bad" timeout 10 bash "$here/run.sh" 2>&1)
  if [ ! -e "$tmp/probes" ] && grep -q 'running the fallback here' <<<"$out"; then
    echo "ok   invalid $bad: no probe, fallback"
  else echo "FAIL invalid $bad"; echo "$out" | head -5 | sed "s/^/     /"; fail=1; fi
done

# The request itself: method, query-string args in order, auth header, URL.
check "request shape (success)" '\001EXIT=0\n\003\000' 0 sprite
argv=$(cat "$tmp/argv")
expect_argv() {
  if grep -qxF -- "$1" <<<"$argv"; then echo "ok   curl arg: $1"
  else echo "FAIL curl arg missing: $1"; fail=1; fi
}
expect_argv "-G"
expect_argv "POST"
expect_argv "Authorization: Bearer test"
expect_argv "https://api.sprites.dev/v1/sprites/spawn-sprite-hermes222/exec"
cmds=$(grep '^cmd=' <<<"$argv" | paste -sd' ')
if [ "$cmds" = "cmd=bash cmd=-l cmd=/home/sprite/.hermes/scripts/gbrain-remote-run.sh" ]; then
  echo "ok   cmd args in order"
else echo "FAIL cmd args: $cmds"; fail=1; fi
if grep -qx -- '-X' <<<"$argv" && [ "$(grep -A1 -x -- '-X' <<<"$argv" | tail -1)" = POST ]; then
  echo "ok   -X POST"
else echo "FAIL -X POST missing"; fail=1; fi

exit "$fail"
