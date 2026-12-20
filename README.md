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
- Estrellas: mapa NASA SVS Deep Star Maps 2020 (4K, convertido de EXR a JPEG), orientado en coordenadas galácticas.
- ISS: modelo NASA 3D Resources «ISS (D) IGOAL» (paneles iROSA, Nauka, radiadores, texturas reales) optimizado a ~14 MB, a escala real (108,5 m de armadura), con reflejos de la Tierra, sombras propias y eclipse al entrar en la sombra de la Tierra. ~2 M de triángulos: las sombras se actualizan 1 de cada 3 cuadros.
- Origen flotante (la ISS en 0,0,0) + buffer de profundidad logarítmico para ir de 1 m a miles de km sin artefactos.

## Recursos pesados (regenerar)
Ver `tools/README.md`: `build_tex.py` (texturas 8K de la Tierra desde fuentes NASA) y `optimize-iss.mjs` (modelo de la ISS).

## Despliegue
- `./deploy.sh` — compila y publica en `/var/www/atack` (nginx + certbot en el VPS).
- `servidor-local/servir.mjs` — servidor estático sin dependencias para servir `dist/` desde otro equipo (p. ej. por un túnel WireGuard).

## Pendiente / límites conocidos
- La capa de nubes base es estática y proviene de un mapa de los ejemplos de three.js (licencia sin verificar).
- Texturas de la Tierra: 8K desde originales NASA; bajo la ISS se superponen las imágenes de GIBS (solo hasta 12×).
- Chromium sin GPU y con poca RAM no puede renderizar el modelo completo de la ISS; en equipos modestos conviene reducir texturas.

## Créditos
NASA Earth Observatory (Blue Marble, Black Marble), GEBCO, NASA GIBS, NASA SVS (Deep Star Maps 2020), NASA 3D Resources (modelo de la ISS), CelesTrak/ARISS (TLE).
