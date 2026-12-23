#!/usr/bin/env bash
# Entry point for the gbrain maintenance cron service.
#
# Primary path (KAN-413): run ~/.hermes/scripts/gbrain-remote-run.sh on the
# hermes sprite through the Sprites 2 exec API, waiting for it to finish so
# the output lands in this service's logs. The sprite holds its own clones of
# the code sources, so that run syncs them, then extracts, embeds and runs one
# hermes scheduler tick (the Monday agent check). An exec request starts a
# stopped Sprites 2 sprite in seconds, so there is no wake step.
#
# Fallback: if the sprite cannot be reached or its run fails, extract stale
# links and embed stale chunks from here, then exit non-zero so the miss shows:
# 1 when the fallback ran cleanly, 2 when one of its phases failed too.
#
# It deliberately does NOT run `gbrain dream`: the cycle's propose_takes phase
# called a chat model for 20-50 minutes a night with nothing consuming the
# output (KAN-357). The Railway OPENAI_API_KEY is scoped to embeddings only.
set -euo pipefail

# No default: the Sprites 2 sprite is new, and the old Sprites 1 sprite does
# not speak this API. Set SPRITE_NAME in Railway once the sprite exists.
SPRITE_NAME="${SPRITE_NAME:-}"
SPRITE_SCRIPT="${SPRITE_SCRIPT:-/home/sprite/.hermes/scripts/gbrain-remote-run.sh}"
# The exec API kills a command at timeout_ms, at most 600000 (10 minutes).
# Nightly runs took 1 to 2.5 minutes in December 2026.
SPRITE_EXEC_TIMEOUT_MS="${SPRITE_EXEC_TIMEOUT_MS:-600000}"
SPRITES_API_VERSION="${SPRITES_API_VERSION:-2026-12-01}"
EMBED_MAX_USD="${EMBED_MAX_USD:-1}"

log() { echo "[gbrain-maintenance] $(date -u +%FT%TZ) $*"; }

# Prints the number from the last EXIT=<n> line of stdin, or nothing.
marker() { tr -cd '[:print:]\n' | sed -nE 's/^EXIT=([0-9]+)$/\1/p' | tail -1; }

# Returns 0 when the sprite run succeeded, 1 when it never started or finished
# with a failure (the fallback is safe), and 2 when it started but its outcome
# is unknown: the sprite may still be running, so a fallback would overlap it.
run_on_sprite() {
  # A missing setting is a failed sprite run, so it still reaches the fallback.
  if [ -z "${SPRITES_TOKEN:-}" ]; then
    log "ERROR: SPRITES_TOKEN is not set (Railway service variable)"
    return 1
  fi
  if [ -z "$SPRITE_NAME" ]; then
    log "ERROR: SPRITE_NAME is not set (Railway service variable)"
    return 1
  fi
  # A whole number of milliseconds from 1000 to 600000, with no leading zero.
  case "$SPRITE_EXEC_TIMEOUT_MS" in
    '' | *[!0-9]* | 0*)
      log "ERROR: SPRITE_EXEC_TIMEOUT_MS (${SPRITE_EXEC_TIMEOUT_MS}) must be a whole number from 1000 to 600000"
      return 1
      ;;
  esac
  if [ "${#SPRITE_EXEC_TIMEOUT_MS}" -gt 6 ] || [ "$SPRITE_EXEC_TIMEOUT_MS" -gt 600000 ] || [ "$SPRITE_EXEC_TIMEOUT_MS" -lt 1000 ]; then
    log "ERROR: SPRITE_EXEC_TIMEOUT_MS (${SPRITE_EXEC_TIMEOUT_MS}) must be a whole number from 1000 to 600000"
    return 1
  fi
  local out req curl_rc=0 http="" max_time events bad started final ftype fcode ecode rc rc_final
  out=$(mktemp)
  req=$(jq -cn --arg script "$SPRITE_SCRIPT" --argjson t "$SPRITE_EXEC_TIMEOUT_MS" \
    '{argv: ["bash", "-l", $script], timeout_ms: $t}')
  # The sprite kills the command at timeout_ms; give the request two minutes
  # more so its final event still arrives.
  max_time=$((SPRITE_EXEC_TIMEOUT_MS / 1000 + 120))
  log "running ${SPRITE_SCRIPT} on ${SPRITE_NAME}"
  # The response is NDJSON: an exec_status event once the command is accepted,
  # stdout and stderr events as output arrives, then a final exec event with
  # exit_status, or an error event. The wrapper's last output line is
  # EXIT=<n> as a second check.
  # No --retry: the POST starts a run, so a retry after a dropped connection
  # would start a second one. Both version headers are sent because the docs
  # name both; an unknown header is ignored.
  http=$(curl -sS --fail-with-body --max-time "$max_time" -o "$out" -w '%{http_code}' \
    -X POST -H "Authorization: Bearer ${SPRITES_TOKEN}" \
    -H "Content-Type: application/json" \
    -H "Sprites-Api-Version: ${SPRITES_API_VERSION}" \
    -H "Sprites-Api-Beta: ${SPRITES_API_VERSION}" \
    --data-binary "$req" \
    "https://api.sprites.dev/v1/sprites/${SPRITE_NAME}/exec") || curl_rc=$?
  # Lines that are not one of the documented events are skipped rather than
  # failing the parse, but counted: a stream with a corrupt or unknown line
  # cannot prove that nothing started.
  events=$(jq -cR 'fromjson? // empty | select(type == "object" and (.type | IN("exec_status", "stdout", "stderr", "exec", "error")))' <"$out")
  bad=$(jq -R 'select(test("\\S")) | (fromjson? // "bad") | select((type == "object" and (.type | IN("exec_status", "stdout", "stderr", "exec", "error"))) | not)' <"$out" | wc -l)
  rm -f "$out"
  # The command's output, in order, for this service's log.
  jq -j 'select(.type == "stdout" or .type == "stderr") | .data // empty' <<<"$events"
  if [ "$curl_rc" -ne 0 ]; then
    case "$curl_rc" in
      # DNS, connect or TLS failure: the request never reached the API.
      6 | 7 | 35 | 60)
        log "ERROR: Sprites exec request failed before the run started (curl exit ${curl_rc})"
        return 1
        ;;
      # An HTTP error status, sent before any output. A 4xx is the API
      # refusing the request (bad token, unknown sprite, bad body, rate
      # limit), so nothing started. A 5xx may come from a gateway after the
      # API took the request, so the run may have started.
      22)
        [ -n "$events" ] && log "response: $(jq -c 'select(.type == "error" or .error != null)' <<<"$events" | tail -1)"
        case "$http" in
          4??)
            log "ERROR: Sprites exec refused the request (HTTP ${http}); the run never started"
            return 1
            ;;
          *)
            log "ERROR: Sprites exec answered HTTP ${http:-unknown}; the sprite may still be running"
            return 2
            ;;
        esac
        ;;
      # Anything else (28 timeout, 18/52/56 dropped mid-stream) happened after
      # the run may have started.
      *)
        log "ERROR: Sprites exec request broke off mid-run (curl exit ${curl_rc}); the sprite may still be running"
        return 2
        ;;
    esac
  fi
  # The run started if the API accepted it (exec_status) or the command
  # produced any output, even when the acceptance line is missing.
  started=$(jq -r 'select(.type == "exec_status" or .type == "stdout" or .type == "stderr") | "yes"' <<<"$events" | head -1)
  final=$(jq -c 'select(.type == "exec" or .type == "error")' <<<"$events" | tail -1)
  ftype=$(jq -r '.type // empty' <<<"$final")
  if [ "$ftype" = error ]; then
    ecode=$(jq -r '.error.code // "unknown"' <<<"$final")
    # exec_timeout: the sprite killed the command at timeout_ms, so nothing
    # is running there and the fallback cannot overlap it.
    if [ "$ecode" = exec_timeout ]; then
      log "ERROR: the sprite run passed SPRITE_EXEC_TIMEOUT_MS (${SPRITE_EXEC_TIMEOUT_MS}) and was killed"
      return 1
    fi
    # A clean stream with an error and no sign of a start is a refusal. With
    # a corrupt line in it, the missing line could have been the start.
    if [ -z "$started" ] && [ "$bad" -eq 0 ]; then
      log "ERROR: Sprites exec refused the run before it started (${ecode})"
      return 1
    fi
    log "ERROR: Sprites exec failed after the run started (${ecode}); the sprite may still be running"
    return 2
  fi
  if [ "$ftype" != exec ]; then
    log "ERROR: response has no final exec event; the sprite may still be running"
    return 2
  fi
  # A finished run must carry a whole-number exit_status; without one the
  # outcome is unknown, not a failure.
  fcode=$(jq -r 'if (.exit_status | type) == "number" and (.exit_status | floor) == .exit_status then .exit_status else empty end' <<<"$final")
  if [ -z "$fcode" ]; then
    log "ERROR: the final exec event has no valid exit_status; not running the fallback"
    return 2
  fi
  # The output must also carry the wrapper's EXIT=<n> line. The last one
  # counts; it need not be the final line, since stderr can follow it. It is
  # read from the stdout events and from the final event's own copy (which
  # is cut at max_output_bytes), so a corrupt or missing chunk does not lose
  # it. If the two copies name different markers, the result is unclear.
  rc=$(jq -j 'select(.type == "stdout") | .data // empty' <<<"$events" | marker)
  rc_final=$(jq -j '.stdout // empty' <<<"$final" | marker)
  if [ -n "$rc" ] && [ -n "$rc_final" ] && [ "$rc" != "$rc_final" ]; then
    log "ERROR: the streamed output says EXIT=${rc} but the final event says EXIT=${rc_final}; not running the fallback"
    return 2
  fi
  rc=${rc:-$rc_final}
  log "sprite process exit ${fcode:-missing}, marker EXIT=${rc:-missing}"
  if [ "$fcode" != 0 ] || [ -z "$rc" ]; then
    return 1
  fi
  # 75: a sprite run already holds its lock (the wrapper prints 75 and exits
  # 0); running the fallback too would overlap it, so count this as done. The
  # flock is released when its holder dies, so only a live (possibly hung) run
  # holds it; warn so a run stuck for days shows up in the logs.
  if [ "$rc" = 75 ]; then
    log "WARN: another sprite run holds the lock; nothing done. If this repeats, check for a hung run on the sprite"
    return 0
  fi
  [ "$rc" = 0 ]
}

run_local() {
  : "${GBRAIN_DATABASE_URL:?GBRAIN_DATABASE_URL is required for the fallback (Railway service variable)}"
  : "${OPENAI_API_KEY:?OPENAI_API_KEY is required for the fallback (Railway service variable)}"

  umask 077
  mkdir -p ~/.gbrain
  cat > ~/.gbrain/config.json <<EOF
{
  "engine": "postgres",
  "database_url": "${GBRAIN_DATABASE_URL}",
  "embedding_model": "openai:text-embedding-3-large",
  "embedding_dimensions": 1536,
  "expansion_model": "openai:gpt-6-luna",
  "chat_model": "openai:gpt-6-luna",
  "schema_pack": "gbrain-base-v2",
  "mcp": {"publish_skills": false},
  "self_upgrade": {"mode": "notify", "mode_prompted": true}
}
EOF

  gbrain() { (cd /opt/gbrain && bun src/cli.ts "$@"); }

  log "fallback: local maintenance, version $(gbrain --version)"

  # Extract stale links.
  log "extract --stale"
  gbrain extract --stale || { log "WARN: extract --stale failed"; FALLBACK_FAILED=$((FALLBACK_FAILED + 1)); }

  # Embed any stale chunks. Without a terminal, embed exits 3 unless a spend
  # cap is given; EMBED_MAX_USD is that cap per run.
  log "embed --stale --catch-up --max-usd ${EMBED_MAX_USD}"
  gbrain embed --stale --catch-up --max-usd "${EMBED_MAX_USD}" || { log "WARN: embed --stale failed"; FALLBACK_FAILED=$((FALLBACK_FAILED + 1)); }

  # Doctor check (fast mode, informational only).
  # Only stdout is parsed, so an error message cannot pass for a score;
  # stderr still reaches the log.
  local doctor score
  doctor=$(gbrain doctor --fast --json) || true
  score=$(echo "$doctor" | grep -oP '"health_score":\s*\K[0-9]+' 2>/dev/null || echo "?")
  log "health score: ${score}/100"
  echo "$doctor" | grep -i '"status":"fail"' 2>/dev/null || log "no FAILs"

  gbrain sources status || true
}

sprite_rc=0
run_on_sprite || sprite_rc=$?
if [ "$sprite_rc" = 0 ]; then
  log "done (sprite)"
  exit 0
fi
if [ "$sprite_rc" = 2 ]; then
  log "skipping the fallback so it cannot overlap a sprite run; exiting 3"
  exit 3
fi

log "sprite path failed; running the fallback here"
FALLBACK_FAILED=0
run_local
if [ "$FALLBACK_FAILED" -gt 0 ]; then
  log "done (fallback, ${FALLBACK_FAILED} phase(s) failed); exiting 2"
  exit 2
fi
log "done (fallback); exiting 1 so the missed sprite run is visible"
exit 1
