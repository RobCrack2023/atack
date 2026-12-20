# Estación Espacial — simulación orbital (Three.js)

Simulación en tiempo real de la ISS sobre la Tierra, publicada en <https://atack.iot-robotics.cl>.

## Comandos
- `npm install` — instala dependencias
- `npm run dev` — servidor local (http://localhost:5173)
- `npm run build` — genera `dist/` (sitio estático, rutas relativas: sirve en la raíz o en una subcarpeta)

## Parámetros de URL
`?t=2026-12-20T15:30:00Z` hora inicial · `?speed=0` pausa · `?cam=iss|wide|earth|cupola` · `?hud=0` oculta la interfaz · `?d=&az=&el=` distancia/ángulo de la cámara orbital al abrir

## Qué hace
- Posición real de la ISS con SGP4 (satellite.js). TLE de CelesTrak (que responde 403 si se le pide muy seguido), con respaldo ARISS y caché de 3 h en el navegador; sin red usa una órbita circular aproximada.
- Imágenes satelitales recientes (NASA GIBS, VIIRS NOAA-21/NOAA-20 o MODIS Aqua del día anterior) en una ventana de 16° alrededor de la ISS, a ~0,6 km/px; reemplazan al mapa base y a las nubes sintéticas. Solo activas con velocidad de simulación ≤ 12×. `?gibs=0` las desactiva.
- Sol y rotación de la Tierra (GMST) según la hora simulada; ciclo día/noche, luces de ciudades, brillo solar en océanos, nubes, atmósfera por dispersión Rayleigh+Mie.
- Estrellas: mapa NASA SVS Deep Star Maps 2020 (4K, convertido de EXR a JPEG), orientado en coordenadas galácticas, más ~15.600 estrellas puntuales reales (catálogo [HYG v4.1](https://github.com/astronexus/HYG-Database), CC BY-SA 4.0, magnitud ≤ 7) con su brillo y color B-V, dibujadas como puntos nítidos (`public/tex/stars.bin`, 94 KB; se regenera con `tools/build_stars.py`). No titilan: no hay atmósfera.
- ISS: modelo NASA 3D Resources «ISS (D) IGOAL» (paneles iROSA, Nauka, radiadores, texturas reales) optimizado a ~14 MB, a escala real (108,5 m de armadura), con reflejos de la Tierra, sombras propias y eclipse al entrar en la sombra de la Tierra. ~2 M de triángulos: las sombras se actualizan 1 de cada 3 cuadros.
- **Interior de la Cúpula** (`?cam=cupola`, botón «Cúpula»): se puede flotar dentro y mirar por sus 7 ventanas (6 trapezoidales y la central de 80 cm). El modelo de la NASA solo trae el exterior, así que el interior es procedural (`src/cupola.js`: marco, ventanas, pasaje al nodo, pasamanos y estación de trabajo robótica), ubicado en la posición real de la Cúpula del modelo (lado nadir de Tranquility). Controles: arrastrar = mirar, W A S D / flechas = flotar, Espacio y C = subir y bajar, rueda = zoom. Detalles técnicos: el plano cercano baja a 1 cm, las sombras se cierran a ±6 m, hay luces puntuales interiores (con intensidad 0 afuera, para no recompilar shaders) y mientras se está dentro se recortan, con planos de corte, los restos del modelo exterior que invaden el volumen (sobre todo `Airlock.001`).
- Origen flotante (la ISS en 0,0,0) + buffer de profundidad logarítmico para ir de 1 m a miles de km sin artefactos.

## Recursos pesados (regenerar)
Ver `tools/README.md`: `build_tex.py` (texturas 8K de la Tierra desde fuentes NASA), `build_stars.py` (catálogo estelar HYG → `stars.bin`) y `optimize-iss.mjs` (modelo de la ISS).

## Despliegue
Corre en el **servidor local** (Ubuntu en casa, `192.168.88.232`); la VPS solo hace de "cara" (nginx + HTTPS) y reenvía por el túnel WireGuard:

```
internet -> VPS (nginx + HTTPS) ==WireGuard== servidor local 10.10.0.2:8091 (atack.service -> servir.mjs -> /opt/atack/dist)
```

- **Actualizar:** doble clic en `deploy\deploy-local.bat` (compila, empaqueta, sube por SSH con clave y reinicia `atack.service`). Solo desde la red de casa.
- `deploy/setup-local.sh` — corre en el servidor: crea el usuario `atack`, instala en `/opt/atack`, abre el 8091 en ufw solo para la VPS (10.10.0.1) y arranca el servicio. `--check` solo comprueba.
- `servidor-local/servir.mjs` — servidor estático sin dependencias (gzip en memoria, caché de 7 días salvo el HTML).
- **En la VPS** (ya hecho): `/etc/nginx/sites-available/atack` hace `proxy_pass http://10.10.0.2:8091;` y cachea `/tex/`, `/models/`, `/assets/` y `/draco/` (zona en `/etc/nginx/conf.d/atack-cache.conf`, 300 MB, 7 días; si el servidor de casa cae, sigue sirviendo lo cacheado). Tras actualizar el sitio, los archivos con hash nuevo se piden solos; para forzar el resto: `rm -rf /var/cache/nginx/atack/* && systemctl reload nginx`. `/var/www/atack` ya no se usa.
- **Diagnóstico (servidor local):** `systemctl status atack`, `journalctl -u atack -n 50`, `sudo wg show`.
- `./deploy.sh` — despliegue antiguo en la VPS (`/var/www/atack`); queda como respaldo.

## Pendiente / límites conocidos
- La capa de nubes base es estática y proviene de un mapa de los ejemplos de three.js (licencia sin verificar).
- Texturas de la Tierra: 8K desde originales NASA; bajo la ISS se superponen las imágenes de GIBS (solo hasta 12×).
- Chromium sin GPU y con poca RAM no puede renderizar el modelo completo de la ISS; en equipos modestos conviene reducir texturas.

## Créditos
NASA Earth Observatory (Blue Marble, Black Marble), GEBCO, NASA GIBS, NASA SVS (Deep Star Maps 2020), HYG Database de David Nash (estrellas, CC BY-SA 4.0), NASA 3D Resources (modelo de la ISS), CelesTrak/ARISS (TLE).
