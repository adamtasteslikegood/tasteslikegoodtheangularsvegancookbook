# Daily gbrain maintenance cron service (Railway).
# Wakes the hermes sprite and runs its maintenance there (curl to the Sprites
# exec API); falls back to `gbrain extract --stale` + `gbrain embed --stale`
# from here, then exits (Railway cron requires the process to exit).
#
# gbrain is NOT on npm (the npm "gbrain" package is an unrelated GPU library).
# It is built from source and pinned by commit SHA so this service never runs
# schema migrations the owner's local gbrain hasn't seen. Bump GBRAIN_COMMIT
# in lockstep with local gbrain upgrades (locally: git -C ~/gbrain rev-parse HEAD).
# gbrain 0.60 declares engines.bun >= 1.4.4.
FROM oven/bun:1.4.4

RUN apt-get update \
    && apt-get install -y --no-install-recommends git ca-certificates curl jq \
    && rm -rf /var/lib/apt/lists/*

# fbf608cf86ea7b2b912ce80151f856a1a47e9533 = v0.60.753.0
ARG GBRAIN_COMMIT=fbf608cf86ea7b2b912ce80151f856a1a47e9533
RUN git clone https://github.com/garrytan/gbrain.git /opt/gbrain \
    && git -C /opt/gbrain checkout "$GBRAIN_COMMIT" \
    && cd /opt/gbrain \
    && bun install --frozen-lockfile

COPY run.sh /run.sh
RUN chmod +x /run.sh

CMD ["/run.sh"]
