#!/usr/bin/env bash
# Run the app for testing on real phones on the same Wi-Fi. Development only: self-signed HTTPS,
# local database, fictional data. Nothing is published to the internet.
set -euo pipefail
cd "$(dirname "$0")/.."
IP="${LAN_IP:-}"
if [ -z "$IP" ]; then
  if command -v ipconfig >/dev/null 2>&1 && ipconfig getifaddr en0 >/dev/null 2>&1; then IP="$(ipconfig getifaddr en0)"
  else IP="$(hostname -I 2>/dev/null | awk '{print $1}')"; fi
fi
[ -n "$IP" ] || { echo "Could not find this computer's network address. Run: LAN_IP=192.168.x.x npm run dev:device"; exit 1; }
ORIGIN="https://$IP:5173"
echo
echo "  Open on the phone:  $ORIGIN"
echo "  (Accept the certificate warning once. See docs/device-testing.md.)"
echo
PUBLIC_ORIGIN="$ORIGIN" npm run dev:api &
API_PID=$!
trap 'kill $API_PID 2>/dev/null' EXIT
DEVICE=1 npm run dev:web
