// Imágenes satelitales recientes de NASA GIBS (VIIRS / MODIS true color) en una ventana alrededor de la ISS.
// Se pide un parche equirectangular (WMS EPSG:4326) centrado un poco por delante de la ISS y se renueva al alejarse.
import * as THREE from 'three';

const WMS = 'https://gibs.earthdata.nasa.gov/wms/epsg4326/best/wms.cgi';
const SIZE = 3072;            // px por lado: ~0.58 km/px con ventanas de 16° de latitud (resolución nativa de VIIRS ~0.4 km)
const HALF_LAT = 8;           // grados
const MAX_SPEED = 12;         // por encima de esta velocidad de simulación el parche no alcanza a renovarse

// Capas con datos hasta hoy (Terra terminó su misión en dic-2026). Se prueban en orden.
const SOURCES = [
  { layer: 'VIIRS_NOAA21_CorrectedReflectance_TrueColor', label: 'VIIRS NOAA-21', back: 1 },
  { layer: 'VIIRS_NOAA20_CorrectedReflectance_TrueColor', label: 'VIIRS NOAA-20', back: 1 },
  { layer: 'MODIS_Aqua_CorrectedReflectance_TrueColor', label: 'MODIS Aqua', back: 1 },
  { layer: 'VIIRS_NOAA20_CorrectedReflectance_TrueColor', label: 'VIIRS NOAA-20', back: 2 },
  { layer: 'MODIS_Aqua_CorrectedReflectance_TrueColor', label: 'MODIS Aqua', back: 2 },
];
const D2R = Math.PI / 180;

const isoDay = (ms, back) => new Date(ms - back * 86400000).toISOString().slice(0, 10);

export class GibsPatch {
  constructor(renderer) {
    this.aniso = renderer.capabilities.getMaxAnisotropy();
    this.blank = new THREE.DataTexture(new Uint8Array([0, 0, 0, 255]), 1, 1);
    this.blank.colorSpace = THREE.SRGBColorSpace;
    this.blank.needsUpdate = true;
    this.texture = this.blank;
    this.box = new THREE.Vector4(0, 0, 1, 1);     // lonMin, latMin, lonSpan, latSpan (radianes)
    this.win = null;
    this.busy = false;
    this.failedUntil = 0;
    this.label = '';
    this.fade = 0;
    this.enabled = true;
    this.sourceIdx = 0;
  }

  /** ventana de 16° de latitud centrada en (lat, lon), recortada a [-180,180] */
  makeWindow(lat, lon) {
    const latC = THREE.MathUtils.clamp(lat, -78 + HALF_LAT - 8, 78 - HALF_LAT + 8);
    const half = Math.min(HALF_LAT / Math.max(Math.cos(latC * D2R), 0.2), 40);
    let lonMin = lon - half;
    if (lonMin < -180) lonMin = -180;
    if (lonMin + 2 * half > 180) lonMin = 180 - 2 * half;
    return { latMin: latC - HALF_LAT, latMax: latC + HALF_LAT, lonMin, lonMax: lonMin + 2 * half, latC, lonC: lonMin + half };
  }

  needsRefresh(lat, lon, dayKey) {
    if (!this.win) return true;
    if (this.win.dayKey !== dayKey) return true;
    const dLat = Math.abs(lat - this.win.latC) / (HALF_LAT * 2);
    const dLon = Math.abs(lon - this.win.lonC) / (this.win.lonMax - this.win.lonMin);
    return dLat > 0.27 || dLon > 0.27;
  }

  /** @param ahead punto de la órbita unos segundos más adelante (para centrar la ventana hacia donde va) */
  update({ lat, lon, ahead, simMs, speed, dt }) {
    const ok = this.enabled && speed <= MAX_SPEED && Math.abs(lat) < 76;
    // fundido de entrada/salida
    const target = ok && this.win ? 1 : 0;
    this.fade += (target - this.fade) * (1 - Math.exp(-dt * 2.5));
    if (!ok || this.busy || performance.now() < this.failedUntil) return;
    const src = SOURCES[this.sourceIdx];
    const dayKey = `${src.layer}|${isoDay(simMs, src.back)}`;
    if (this.needsRefresh(lat, lon, dayKey)) this.load(ahead, dayKey, src, simMs);
  }

  async load(center, dayKey, src, simMs) {
    this.busy = true;
    const w = this.makeWindow(center.lat, center.lon);
    w.dayKey = dayKey;
    const url = `${WMS}?SERVICE=WMS&VERSION=1.3.0&REQUEST=GetMap&LAYERS=${src.layer}&STYLES=&CRS=EPSG:4326`
      + `&BBOX=${w.latMin},${w.lonMin},${w.latMax},${w.lonMax}&WIDTH=${SIZE}&HEIGHT=${SIZE}&FORMAT=image/jpeg&TIME=${isoDay(simMs, src.back)}`;
    try {
      const tex = await new Promise((res, rej) => new THREE.TextureLoader().load(url, res, undefined, rej));
      if (!this.hasData(tex.image)) {
        tex.dispose();
        // sin datos para esa fecha/capa: probar la siguiente fuente
        this.sourceIdx = (this.sourceIdx + 1) % SOURCES.length;
        this.failedUntil = performance.now() + (this.sourceIdx === 0 ? 60000 : 500);
        return;
      }
      tex.colorSpace = THREE.SRGBColorSpace;
      tex.anisotropy = this.aniso;
      tex.wrapS = tex.wrapT = THREE.ClampToEdgeWrapping;
      const old = this.texture;
      this.texture = tex;
      if (old !== this.blank) old.dispose();
      this.win = w;
      this.box.set(w.lonMin * D2R, w.latMin * D2R, (w.lonMax - w.lonMin) * D2R, (w.latMax - w.latMin) * D2R);
      this.label = `${src.label} · ${isoDay(simMs, src.back)}`;
    } catch (e) {
      this.failedUntil = performance.now() + 20000;    // sin red o GIBS caído: reintentar más tarde
    } finally {
      this.busy = false;
    }
  }

  /** ¿el parche trae imagen o es casi todo negro (sin pasada del satélite)? */
  hasData(img) {
    const c = document.createElement('canvas');
    c.width = c.height = 24;
    const g = c.getContext('2d', { willReadFrequently: true });
    g.drawImage(img, 0, 0, 24, 24);
    const d = g.getImageData(0, 0, 24, 24).data;
    let lit = 0;
    for (let i = 0; i < d.length; i += 4) if (d[i] + d[i + 1] + d[i + 2] > 24) lit++;
    return lit / (24 * 24) > 0.35;
  }
}
