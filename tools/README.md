# Herramientas de generación de recursos

Estos scripts **no se ejecutan en producción**: generan los archivos pesados de `public/`.

## `build_tex.py` — texturas de la Tierra (8K)
Requiere `numpy pillow scipy`. Fuentes NASA (descargarlas en una carpeta y apuntar `NASA_SRC`):
`day_dec.jpg` (Blue Marble NG diciembre), `elev.jpg` (GEBCO), `night.jpg` (Black Marble 2016), `topobathy.jpg`, `bath.jpg`, `old_data.jpg`
(mapa de nubes). Salida en `OUT_DIR` (por defecto `public/tex`). Usa poca RAM (decodifica a media resolución).

## `optimize-iss.mjs` — modelo de la ISS
Parte de «International Space Station (ISS) (D) (IGOAL)» de <https://github.com/nasa/NASA-3D-Resources>. Instrucciones en el encabezado del script.
En el GLB: cenit = +Y, proa = −X, estribor = +Z, armadura de 108,5 m a lo largo de Z.

## build_stars.py (estrellas puntuales)
Genera `public/tex/stars.bin` (~15.600 estrellas, mag <= 7) a partir del catálogo HYG v4.1
(<https://github.com/astronexus/HYG-Database>, `hyg/CURRENT/hygdata_v41.csv`, CC BY-SA 4.0):

    python tools/build_stars.py ruta/hygdata_v41.csv 7.0
