#!/usr/bin/env bash
#
# Instala/actualiza la Estación Espacial en el SERVIDOR LOCAL (Ubuntu en casa), detrás de la VPS pública:
#   internet -> VPS (nginx + HTTPS) -> túnel WireGuard -> 10.10.0.2:8091 (servir.mjs, sitio estático)
#
# Es idempotente: se puede ejecutar las veces que haga falta. El paquete trae dist/ ya compilado (no hace falta npm aquí).
# NO toca: nginx/HTTPS (están en la VPS), el túnel WireGuard, ni los demás servicios (IslaKraft, etc.).
# Sí hace, la primera vez: crear el usuario `atack` y abrir el puerto 8091 en ufw solo para la VPS (10.10.0.1).
#
#   sudo bash setup-local.sh [paquete.tar.gz]          instala/actualiza
#   sudo bash setup-local.sh --check [paquete.tar.gz]  solo comprueba y enseña qué cambiaría
#
set -euo pipefail

APP_DIR=/opt/atack
UNIT=/etc/systemd/system/atack.service
APP_USER=atack
PORT=8091
WG_IP=10.10.0.2
VPS_IP=10.10.0.1
HERE="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"

CHECK=0
if [ "${1:-}" = "--check" ]; then CHECK=1; shift; fi
TARBALL="${1:-/tmp/atack.tar.gz}"

say()  { printf '\n\033[1;32m==> %s\033[0m\n' "$*"; }
warn() { printf '\033[1;33mAVISO: %s\033[0m\n' "$*"; }
die()  { printf '\n\033[1;31mERROR: %s\033[0m\n' "$*" >&2; exit 1; }

[ "$(id -u)" -eq 0 ] || die "Ejecuta este script como root (sudo bash setup-local.sh)."
[ -f "$TARBALL" ] || die "No encuentro el paquete: $TARBALL"
[ -f "$HERE/atack.service" ] || die "Falta $HERE/atack.service (¿se extrajo la carpeta deploy completa?)."

say "1/5 Comprobando el servidor"
command -v node >/dev/null || die "No hay Node.js instalado."
NODE_MAJOR_NOW=$(node -p 'process.versions.node.split(".")[0]')
[ "$NODE_MAJOR_NOW" -ge 18 ] || die "servir.mjs necesita Node 18 o superior (hay $(node -v))."
NODE_BIN="$(command -v node)"
echo "node $(node -v)"
if ip -br addr show wg0 2>/dev/null | grep -q "$WG_IP"; then echo "túnel wg0 ($WG_IP): arriba"; else warn "wg0 no tiene $WG_IP: la VPS no podrá entregar el sitio."; fi
if ss -ltn "sport = :$PORT" 2>/dev/null | grep -q LISTEN && ! systemctl is-active --quiet atack; then
  die "El puerto $PORT ya está en uso por otro programa."
fi

say "2/5 Comprobando el paquete"
TMP="$(mktemp -d)"; trap 'rm -rf "$TMP"' EXIT
tar -xzf "$TARBALL" -C "$TMP" --strip-components=1
for f in servidor-local/servir.mjs dist/index.html dist/models/iss.glb dist/tex/earth_day_8k.jpg; do
  [ -f "$TMP/$f" ] || die "El paquete no parece completo (falta $f). No se ha tocado nada."
done
echo "paquete válido ($(du -sh "$TMP/dist" | cut -f1) de sitio)"
if [ -d "$APP_DIR/dist" ]; then
  echo "diferencias respecto a lo instalado: $(diff -rq "$TMP/dist" "$APP_DIR/dist" 2>/dev/null | wc -l) archivo(s)"
fi
if [ "$CHECK" -eq 1 ]; then
  printf '\n\033[1;32m%s\033[0m\n' "Comprobación terminada: no se ha modificado nada."
  exit 0
fi

say "3/5 Usuario y código en $APP_DIR"
id "$APP_USER" >/dev/null 2>&1 || { useradd --system --no-create-home --shell /usr/sbin/nologin "$APP_USER"; echo "usuario $APP_USER creado"; }
mkdir -p "$APP_DIR"
# El sitio nuevo se prepara aparte y se cambia de golpe, para no dejar el sitio a medias si algo falla.
rm -rf "$APP_DIR/dist.new"
cp -a "$TMP/dist" "$APP_DIR/dist.new"
install -m 644 "$TMP/servidor-local/servir.mjs" "$APP_DIR/servir.mjs"
rm -rf "$APP_DIR/dist.old"
[ -d "$APP_DIR/dist" ] && mv "$APP_DIR/dist" "$APP_DIR/dist.old"
mv "$APP_DIR/dist.new" "$APP_DIR/dist"
rm -rf "$APP_DIR/dist.old"
chown -R root:root "$APP_DIR"
chmod -R go-w "$APP_DIR"
chmod 755 "$APP_DIR"
find "$APP_DIR" -type d -exec chmod 755 {} +
find "$APP_DIR" -type f -exec chmod 644 {} +
runuser -u "$APP_USER" -- test -r "$APP_DIR/dist/index.html" || die "El usuario $APP_USER no puede leer $APP_DIR."

NEW_UNIT="$(mktemp)"
sed "s#^ExecStart=.*#ExecStart=$NODE_BIN servir.mjs#" "$HERE/atack.service" > "$NEW_UNIT"
if ! cmp -s "$NEW_UNIT" "$UNIT" 2>/dev/null; then
  install -m 644 "$NEW_UNIT" "$UNIT"
  systemctl daemon-reload
  echo "unidad atack.service instalada/actualizada"
else
  echo "unidad atack.service sin cambios"
fi
rm -f "$NEW_UNIT"

say "4/5 Cortafuegos (solo la VPS puede entrar al puerto $PORT)"
if command -v ufw >/dev/null && ufw status | grep -q "Status: active"; then
  if ufw status | grep -qE "^$PORT/tcp .*ALLOW.*$VPS_IP"; then
    echo "regla ufw ya existe"
  else
    ufw allow from "$VPS_IP" to any port "$PORT" proto tcp comment 'atack via wg'
  fi
else
  warn "ufw no está activo: no se creó ninguna regla."
fi

say "5/5 Arrancando el servicio"
systemctl enable atack >/dev/null 2>&1 || true
systemctl restart atack
for _ in $(seq 1 20); do
  curl -fsS -o /dev/null "http://$WG_IP:$PORT/" 2>/dev/null && break
  sleep 1
done
if curl -fsS -o /dev/null "http://$WG_IP:$PORT/"; then
  echo "El sitio responde en http://$WG_IP:$PORT: OK"
else
  systemctl --no-pager --lines=20 status atack || true
  die "El sitio no responde. Mira: journalctl -u atack -n 50"
fi
echo "modelo de la ISS: HTTP $(curl -s -o /dev/null -w '%{http_code} %{size_download} bytes' "http://$WG_IP:$PORT/models/iss.glb")"

printf '\n\033[1;32m%s\033[0m\n' "=============================================="
printf '\033[1;32m%s\033[0m\n'   " Estación Espacial instalada en el servidor local"
printf '\033[1;32m%s\033[0m\n\n' "=============================================="
echo " Estado:   systemctl status atack"
echo " Registro: journalctl -u atack -f"
echo " Falta (una sola vez): en la VPS, nginx de atack.iot-robotics.cl -> proxy_pass http://$WG_IP:$PORT;"
echo
