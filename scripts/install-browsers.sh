#!/usr/bin/env bash
# Install the Firefox and WebKit builds of the pinned playwright-core, retrying a stalled install.
#   scripts/install-browsers.sh            (CI; needs GNU timeout, so not macOS)
#   scripts/install-browsers.sh <command>  (runs <command> in place of the installer: for tests)
# On GitHub's runners the install has stalled for 10 minutes while apt fetched the system packages
# that --with-deps needs (one mirror download after another, with pauses of 10 to 25 seconds). An
# install that works takes about a minute, so a try gets 170 seconds and three tries fit in the
# 10 minutes that the calling step allows. Packages already downloaded stay in apt's cache, so a
# later try only fetches the rest.
set -euo pipefail

attempts=3
seconds_per_attempt="${INSTALL_ATTEMPT_SECONDS:-170}"
pause_seconds="${INSTALL_PAUSE_SECONDS:-5}"

if [ "$#" -eq 0 ]; then
  set -- pnpm --filter @packmein/harness exec playwright-core install --with-deps firefox webkit
fi

command -v timeout >/dev/null || { echo "needs GNU timeout (coreutils)" >&2; exit 1; }

if [ "${GITHUB_ACTIONS:-}" = "true" ]; then
  # Retry a file, drop a mirror that goes silent for 30 seconds (this does not cover a slow but
  # steady one), and let a later try wait for apt's lock if a killed try left apt running.
  printf 'Acquire::Retries "3";\nAcquire::http::Timeout "30";\nAcquire::https::Timeout "30";\nDPkg::Lock::Timeout "60";\n' |
    sudo tee /etc/apt/apt.conf.d/80-install-retries >/dev/null
fi

for attempt in $(seq 1 "$attempts"); do
  echo "install attempt $attempt of $attempts (limit ${seconds_per_attempt}s)"
  status=0
  timeout --kill-after=10 "$seconds_per_attempt" "$@" || status=$?
  if [ "$status" -eq 0 ]; then
    exit 0
  fi
  echo "install attempt $attempt exited with $status (124 means it timed out)"
  if [ "$attempt" -lt "$attempts" ]; then
    if [ "${GITHUB_ACTIONS:-}" = "true" ]; then
      # timeout cannot signal root processes started by sudo, so stop a leftover apt, then finish
      # any half-configured package a kill left behind.
      sudo pkill -KILL -x apt-get || true
      sudo pkill -KILL -f /usr/lib/apt/methods/ || true
      sudo timeout 30 dpkg --configure -a || true
    fi
    sleep "$pause_seconds"
  fi
done
echo "install failed after $attempts attempts" >&2
exit 1
