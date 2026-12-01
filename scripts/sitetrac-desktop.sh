#!/usr/bin/env bash
set -euo pipefail

# Ensure mise-managed Node/npm is on PATH when launched from GUI app launcher
export PATH="/home/gryngo/.local/share/mise/installs/node/latest/bin:/home/gryngo/.local/share/mise/shims:/usr/share/omarchy/bin:/usr/local/bin:/usr/bin:${PATH}"

APP_DIR="/home/gryngo/Projects/SiteTrac"
PORT="4747"
URL="http://127.0.0.1:${PORT}"

if [ ! -d "${APP_DIR}/dist" ]; then
  npm --prefix "${APP_DIR}" run build
fi

# Start local static server if not already running on port 4747
if ! ss -ltn | grep -q ":${PORT} "; then
  nohup npm --prefix "${APP_DIR}" run preview >/tmp/sitetrac-preview.log 2>&1 &
  for _ in $(seq 1 30); do
    if ss -ltn | grep -q ":${PORT} "; then
      break
    fi
    sleep 0.2
  done
fi

# Launch as a dedicated app window on Omarchy / Linux desktop
if command -v omarchy-launch-webapp >/dev/null 2>&1; then
  exec omarchy-launch-webapp "${URL}"
elif command -v chromium >/dev/null 2>&1; then
  exec chromium --app="${URL}" --class=SiteTrac
elif command -v brave >/dev/null 2>&1; then
  exec brave --app="${URL}" --class=SiteTrac
elif command -v google-chrome-stable >/dev/null 2>&1; then
  exec google-chrome-stable --app="${URL}" --class=SiteTrac
else
  exec xdg-open "${URL}"
fi
