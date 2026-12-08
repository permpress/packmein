#!/usr/bin/env bash
# Install the Firefox and WebKit builds of the pinned playwright-core, retrying a stalled install.
#   scripts/install-browsers.sh            (CI; also fine locally)
#   scripts/install-browsers.sh <command>  (runs <command> in place of the installer: for tests)
# On GitHub's runners the install has stalled for 10 minutes while apt fetched the system packages
# that --with-deps needs (one mirror download after another, with pauses of 10 to 25 seconds). An
# install that works takes about a minute, so a try gets 3 minutes and three tries fit in the
# 10 minutes that the calling step allows. Packages already downloaded stay in apt's cache, so a
# later try only fetches the rest.
set -euo pipefail

attempts=3
seconds_per_attempt="${INSTALL_ATTEMPT_SECONDS:-180}"
pause_seconds="${INSTALL_PAUSE_SECONDS:-5}"

if [ "$#" -eq 0 ]; then
  set -- pnpm --filter @packmein/harness exec playwright-core install --with-deps firefox webkit
fi

if [ "${GITHUB_ACTIONS:-}" = "true" ]; then
  # Make apt give up on a silent mirror after 30 seconds and retry that file, instead of waiting.
  printf 'Acquire::Retries "3";\nAcquire::http::Timeout "30";\nAcquire::https::Timeout "30";\n' |
    sudo tee /etc/apt/apt.conf.d/80-install-retries >/dev/null
fi

for attempt in $(seq 1 "$attempts"); do
  echo "install attempt $attempt of $attempts (limit ${seconds_per_attempt}s)"
  if timeout --kill-after=10 "$seconds_per_attempt" "$@"; then
    exit 0
  fi
  echo "install attempt $attempt failed or timed out"
  if [ "$attempt" -lt "$attempts" ]; then
    # A kill during unpacking would leave dpkg half-configured; this finishes it.
    if [ "${GITHUB_ACTIONS:-}" = "true" ]; then sudo dpkg --configure -a || true; fi
    sleep "$pause_seconds"
  fi
done
echo "install failed after $attempts attempts" >&2
exit 1
