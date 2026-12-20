#!/usr/bin/env bash
# Recompila y publica en https://atack.iot-robotics.cl (nginx sirve /var/www/atack)
set -euo pipefail
cd "$(dirname "$0")"
npm run build
rsync -a --delete dist/ /var/www/atack/
chmod -R a+rX /var/www/atack
echo "Publicado en https://atack.iot-robotics.cl"
