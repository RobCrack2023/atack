import numpy as np
from PIL import Image, ImageFilter
Image.MAX_IMAGE_PIXELS = None
import os
S = os.environ.get("NASA_SRC", "nasa")   # carpeta con day_dec.jpg, elev.jpg, night.jpg, topobathy.jpg, bath.jpg, old_data.jpg (ver tools/README.md)
OUT = os.environ.get("OUT_DIR", "public/tex")
W, H = 8192, 4096

def open_half(path, mode="RGB"):
    im = Image.open(path)
    im.draft(mode, (im.size[0] // 2, im.size[1] // 2))   # decodifica a 1/2 para no agotar la RAM (el servidor tiene <1 GB)
    im.load()
    return im.convert(mode)

# 1) máscara de tierra desde la base Blue Marble (el océano es exactamente RGB 2,5,20)
base = open_half(f"{S}/nasa/day_dec.jpg")
bw, bh = base.size
print("base", base.size)
ocean = np.array([2, 5, 20], np.int16)
cand = np.zeros((bh, bw), bool)
for y0 in range(0, bh, 540):
    band = np.asarray(base.crop((0, y0, bw, min(y0 + 540, bh)))).astype(np.int16)
    r, g, b = band[..., 0], band[..., 1], band[..., 2]
    exact = (np.abs(band - ocean) <= 8).all(-1)
    dark_blue = (b >= g) & (b >= r) & (band.max(-1) < 60)
    cand[y0:y0 + band.shape[0]] = exact | dark_blue
# solo cuerpos de agua grandes (descarta manchas de nieve sombreada y puntos sueltos)
from scipy import ndimage
lab, nlab = ndimage.label(cand)
sizes = ndimage.sum(cand, lab, index=np.arange(1, nlab + 1))
keep = np.zeros(nlab + 1, bool); keep[1:] = sizes > 1500
water = keep[lab]
del lab, cand
mask = np.where(water, 0, 255).astype(np.uint8)
land = Image.fromarray(mask).resize((W, H), Image.BOX)
del mask
print("land fraction", (np.asarray(land) > 127).mean().round(3))

# 2) albedo: tierra = base (sin relieve pintado); océano = topografía+batimetría (color según profundidad)
base8 = base.resize((W, H), Image.LANCZOS); del base
# océano coloreado por batimetría GEBCO (255 = tierra/somero, valores bajos = profundo)
bath = np.asarray(open_half(f"{S}/nasa/bath.jpg", "L").resize((W, H), Image.LANCZOS).filter(ImageFilter.GaussianBlur(1.2))).astype(np.float32)
stops = np.array([0, 44, 110, 150, 200, 235, 248, 255], np.float32)
ramp = np.array([[2, 9, 30], [2, 12, 40], [3, 24, 66], [5, 34, 82], [8, 46, 94], [12, 60, 102], [17, 72, 106], [22, 82, 110]], np.float32)
tb8 = Image.fromarray(np.dstack([np.interp(bath, stops, ramp[:, c]) for c in range(3)]).astype(np.uint8))
del bath
out = np.zeros((H, W, 3), np.uint8)
la = np.asarray(land)
# la costa se toma de topo+batimetría (la tierra se encoge 2 px) para evitar el halo oscuro del océano plano
la_e = np.asarray(land.filter(ImageFilter.MinFilter(5)).filter(ImageFilter.GaussianBlur(0.9)))
for y0 in range(0, H, 512):
    sl = slice(y0, min(y0 + 512, H))
    m = la_e[sl].astype(np.float32)[..., None] / 255.0
    m = np.clip((m - 0.5) * 1.4 + 0.5, 0, 1)
    a = np.asarray(base8.crop((0, sl.start, W, sl.stop))).astype(np.float32)
    b = np.asarray(tb8.crop((0, sl.start, W, sl.stop))).astype(np.float32)
    out[sl] = np.clip(a * m + b * (1 - m) + 0.5, 0, 255).astype(np.uint8)
del base8, tb8
Image.fromarray(out).save(f"{OUT}/earth_day_8k.jpg", quality=90, optimize=True, progressive=True)
del out
print("day ok")

# 3) datos: R = elevación, G = tierra, B = nubes
el = open_half(f"{S}/nasa/elev.jpg", "L").resize((W, H), Image.LANCZOS).filter(ImageFilter.GaussianBlur(1.4))
old = Image.open(f"{S}/nasa/old_data.jpg").split()[2]
# el mapa de origen (4096 px, ~10 km/px) trae bloques JPEG de 8x8: se suavizan ANTES de ampliar, o se ven como cuadrículas
# en las nubes y sus sombras al acercarse a la Tierra. El detalle fino lo pone el shader (fbm).
old = old.filter(ImageFilter.GaussianBlur(1.5))
clouds = np.asarray(old.resize((W, H), Image.BICUBIC)).astype(np.float32) / 255.0
lat = np.linspace(90, -90, H)[:, None]
clouds *= np.clip(1.15 - (np.abs(lat) - 72) / 18.0 * 0.6, 0.45, 1.0)
data = np.dstack([np.asarray(el), la, np.clip(clouds * 255, 0, 255).astype(np.uint8)])
Image.fromarray(data).save(f"{OUT}/earth_data_8k.jpg", quality=86, subsampling=0, optimize=True, progressive=True)
print("data ok")

# 4) luces nocturnas sin el fondo azulado
nw, nh = 6144, 3072
n = np.asarray(open_half(f"{S}/nasa/night.jpg").resize((nw, nh), Image.LANCZOS)).astype(np.float32)
lights = np.clip(n - n[..., 2:3] * np.array([0.50, 0.42, 1.0], np.float32), 0, 255)
Image.fromarray(lights.astype(np.uint8)).save(f"{OUT}/earth_night_6k.jpg", quality=90, optimize=True, progressive=True)
print("night ok")
