#!/usr/bin/env bash
# Mocked tests for run.sh's handling of the Sprites 2 HTTP exec response.
# A fake curl writes a canned NDJSON body; the fallback is never reached with
# credentials, so nothing touches a database or pays for embeddings.
# Run: bash scripts/gbrain-maintenance/test_run.sh
set -u
here="$(cd "$(dirname "$0")" && pwd)"
tmp="$(mktemp -d)"
trap 'rm -rf "$tmp"' EXIT

cat >"$tmp/curl" <<'MOCK'
#!/usr/bin/env bash
printf '%s\n' "$@" >"$ARGV_FILE"
echo x >>"${CALLS:-/dev/null}"
# -w '%{http_code}' prints the status: HTTP_CODE, or 000 when curl failed to
# connect, or 200.
if printf '%s\n' "$@" | grep -qxF '%{http_code}'; then
  case "${CURL_RC:-0}" in 6 | 7 | 35 | 60) printf 000 ;; *) printf '%s' "${HTTP_CODE:-200}" ;; esac
fi
while [ $# -gt 0 ]; do
  if [ "$1" = -o ]; then printf '%s' "$BODY" >"$2"; shift; fi
  shift
done
exit "${CURL_RC:-0}"
MOCK
chmod +x "$tmp/curl"

# NDJSON helpers: one event per line.
st='{"type":"exec_status","status":"running"}'
out() { jq -cn --arg d "$1" '{type: "stdout", data: $d}'; }
err() { jq -cn --arg d "$1" '{type: "stderr", data: $d}'; }
done_ev() { jq -cn --argjson s "$1" '{type: "exec", exit_status: $s}'; }
error_ev() { jq -cn --arg c "$1" '{type: "error", error: {code: $c, message: "x", details: {}, request_id: null}}'; }
lines() { printf '%s\n' "$@"; }

fail=0
# expect: "sprite" (exit 0, no fallback), "fallback" (fallback entered) or
# "skipped" (exit 3: the sprite may still be running, so no fallback)
check() {
  local name="$1" body="$2" curl_rc="$3" expect="$4" out code got
  rm -f "$tmp/calls"
  out=$(env -u GBRAIN_DATABASE_URL -u OPENAI_API_KEY PATH="$tmp:$PATH" \
    SPRITES_TOKEN=test SPRITE_NAME="${NAME-hermes2}" BODY="$body" CURL_RC="$curl_rc" \
    ARGV_FILE="$tmp/argv" CALLS="$tmp/calls" HTTP_CODE="${HTTP-200}" ${EXTRA:+"$EXTRA"} \
    bash "$here/run.sh" 2>&1)
  code=$?
  if grep -q 'running the fallback here' <<<"$out"; then got=fallback
  elif [ "$code" = 0 ]; then got=sprite
  elif [ "$code" = 3 ]; then got=skipped
  else got="exit $code"; fi
  if [ "$got" = "$expect" ]; then echo "ok   $name"
  else echo "FAIL $name: expected $expect, got $got"; echo "$out" | sed 's/^/     /'; fail=1; fi
  LAST_OUT=$out
}

check "success" "$(lines "$st" "$(out $'hi\nEXIT=0\n')" "$(done_ev 0)")" 0 sprite
check "lock held (marker 75, exit 0)" "$(lines "$st" "$(out $'EXIT=75\n')" "$(done_ev 0)")" 0 sprite
check "marker 0, process exit 1" "$(lines "$st" "$(out $'EXIT=0\n')" "$(done_ev 1)")" 0 fallback
check "marker 1, process exit 1" "$(lines "$st" "$(out $'EXIT=1\n')" "$(done_ev 1)")" 0 fallback
check "marker 75, process exit 75" "$(lines "$st" "$(out $'EXIT=75\n')" "$(done_ev 75)")" 0 fallback
check "no marker" "$(lines "$st" "$(out $'done\n')" "$(done_ev 0)")" 0 fallback
check "stderr after marker" "$(lines "$st" "$(out $'EXIT=0\n')" "$(err $'warn\n')" "$(done_ev 0)")" 0 sprite
check "marker split across two events" "$(lines "$st" "$(out $'ok\nEXI')" "$(out $'T=0\n')" "$(done_ev 0)")" 0 sprite
check "marker only in the final event" "$(lines "$st" '{"type":"exec","exit_status":0,"stdout":"EXIT=0\n"}')" 0 sprite
check "a later marker wins" "$(lines "$st" "$(out $'EXIT=0\nEXIT=1\n')" "$(done_ev 0)")" 0 fallback
check "non-JSON line is skipped" "$(lines "$st" 'garbage' "$(out $'EXIT=0\n')" "$(done_ev 0)")" 0 sprite
check "no final event (cut short)" "$(lines "$st" "$(out $'EXIT=0\n')")" 0 skipped
check "empty 200 body" '' 0 skipped
check "killed at timeout_ms" "$(lines "$st" "$(out $'working\n')" "$(error_ev exec_timeout)")" 0 fallback
check "other error after start" "$(lines "$st" "$(out $'working\n')" "$(error_ev internal)")" 0 skipped
check "error before start" "$(error_ev not_found)" 0 fallback
HTTP=401 check "request refused (HTTP 401)" '{"error":"authentication failed"}' 22 fallback
HTTP=404 check "unknown sprite (HTTP 404)" '{"error":"not found"}' 22 fallback
HTTP=429 check "rate limited (HTTP 429)" '{"error":"slow down"}' 22 fallback
HTTP=502 check "gateway error (HTTP 502)" 'bad gateway' 22 skipped
HTTP=504 check "gateway timeout (HTTP 504)" '' 22 skipped
HTTP=500 check "server error (HTTP 500)" '{"error":"internal"}' 22 skipped
check "output, no acceptance, then error" "$(lines "$(out $'working\n')" "$(error_ev internal)")" 0 skipped
check "stderr only, no acceptance, then error" "$(lines "$(err $'warn\n')" "$(error_ev internal)")" 0 skipped
check "corrupt acceptance, output, then error" "$(lines '{"type":"exec_sta' "$(out $'working\n')" "$(error_ev internal)")" 0 skipped
check "corrupt acceptance, then error, no output" "$(lines '{"type":"exec_sta' "$(error_ev internal)")" 0 skipped
check "misspelled event type, then error" "$(lines '{"type":"exec_statu","status":"running"}' "$(error_ev internal)")" 0 skipped
check "event with no type, then error" "$(lines '{"status":"running"}' "$(error_ev internal)")" 0 skipped
check "lock marker, final event without exit_status" "$(lines "$st" "$(out $'EXIT=75\n')" '{"type":"exec"}')" 0 skipped
check "exit_status not a number" "$(lines "$st" "$(out $'EXIT=0\n')" '{"type":"exec","exit_status":"0"}')" 0 skipped
check "exit_status not whole" "$(lines "$st" "$(out $'EXIT=0\n')" '{"type":"exec","exit_status":0.5}')" 0 skipped
check "corrupt marker chunk, lock marker in final copy" "$(lines "$st" "$(out $'starting\n')" '{"type":"stdout","da' '{"type":"exec","exit_status":0,"stdout":"starting\nEXIT=75\n"}')" 0 sprite
check "streamed and final markers disagree" "$(lines "$st" "$(out $'EXIT=0\n')" '{"type":"exec","exit_status":0,"stdout":"EXIT=75\n"}')" 0 skipped
check "streamed and final markers agree" "$(lines "$st" "$(out $'EXIT=0\n')" '{"type":"exec","exit_status":0,"stdout":"EXIT=0\n"}')" 0 sprite
check "connect failed" '' 7 fallback
check "timeout mid-run" "$(lines "$st" "$(out $'working\n')")" 28 skipped
check "connection dropped mid-run" "$(lines "$st" "$(out $'working\n')")" 56 skipped
# The command's output reaches this service's log.
check "output is logged" "$(lines "$st" "$(out $'synced backend\nEXIT=0\n')" "$(done_ev 0)")" 0 sprite
if grep -q 'synced backend' <<<"$LAST_OUT"; then echo "ok   sprite output in the log"
else echo "FAIL sprite output missing from the log"; fail=1; fi

# Missing or bad settings: no request is sent and the fallback runs.
NAME='' check "no SPRITE_NAME" "$(lines "$st" "$(done_ev 0)")" 0 fallback
if [ ! -e "$tmp/calls" ]; then echo "ok   no SPRITE_NAME: no request"; else echo "FAIL no SPRITE_NAME sent a request"; fail=1; fi
for bad in abc 1.5 -5 0 0600000 999 600001 7000000 18446744073709551615; do
  EXTRA="SPRITE_EXEC_TIMEOUT_MS=$bad" check "invalid SPRITE_EXEC_TIMEOUT_MS=$bad" "$(lines "$st" "$(done_ev 0)")" 0 fallback
  if [ -e "$tmp/calls" ]; then echo "FAIL SPRITE_EXEC_TIMEOUT_MS=$bad sent a request"; fail=1; fi
done
EXTRA="SPRITE_EXEC_TIMEOUT_MS=1000" check "lowest SPRITE_EXEC_TIMEOUT_MS" "$(lines "$st" "$(out $'EXIT=0\n')" "$(done_ev 0)")" 0 sprite

# The request itself: method, headers, URL and JSON body.
check "request shape (success)" "$(lines "$st" "$(out $'EXIT=0\n')" "$(done_ev 0)")" 0 sprite
argv=$(cat "$tmp/argv")
expect_argv() {
  if grep -qxF -- "$1" <<<"$argv"; then echo "ok   curl arg: $1"
  else echo "FAIL curl arg missing: $1"; fail=1; fi
}
expect_argv "POST"
expect_argv "Authorization: Bearer test"
expect_argv "Content-Type: application/json"
expect_argv "Sprites-Api-Version: 2026-12-01"
expect_argv "Sprites-Api-Beta: 2026-12-01"
expect_argv "https://api.sprites.dev/v1/sprites/hermes2/exec"
expect_argv "720"
body=$(grep -A1 -x -- '--data-binary' <<<"$argv" | tail -1)
if [ "$(jq -c . <<<"$body")" = '{"argv":["bash","-l","/home/sprite/.hermes/scripts/gbrain-remote-run.sh"],"timeout_ms":600000}' ]; then
  echo "ok   request body"
else echo "FAIL request body: $body"; fail=1; fi
if grep -qx -- '--retry' <<<"$argv"; then echo "FAIL the run request must not retry"; fail=1; else echo "ok   no --retry"; fi
# Exactly one POST per run, whatever the outcome.
for case_ in "0 $(lines "$st" "$(out $'EXIT=0\n')" "$(done_ev 0)")" "56 $(lines "$st")" "22 x"; do
  rc_=${case_%% *}; body_=${case_#* }
  HTTP=502 check "one POST (curl exit ${rc_})" "$body_" "$rc_" "$([ "$rc_" = 0 ] && echo sprite || echo skipped)"
  if [ "$(wc -l <"$tmp/calls")" = 1 ]; then echo "ok   exactly one POST (curl exit ${rc_})"
  else echo "FAIL $(wc -l <"$tmp/calls") POSTs (curl exit ${rc_})"; fail=1; fi
done

exit "$fail"
