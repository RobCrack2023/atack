// Astronomía básica: posición del Sol, órbita de la ISS (TLE real o aproximada) y conversión de ejes.
import * as sat from 'satellite.js';

export const R_EARTH_KM = 6371.0;
export const MU = 398600.4418; // km^3/s^2
const D2R = Math.PI / 180;

// ECI (x hacia equinoccio, z hacia polo norte) -> escena three.js (y hacia polo norte)
export const eciToScene = (x, y, z) => [x, z, -y];

/** Dirección unitaria al Sol en ECI (aprox. Meeus, error < 0.01°) */
export function sunDirectionECI(date) {
  const n = date.getTime() / 86400000 + 2440587.5 - 2451545.0; // días desde J2000
  const L = (280.46 + 0.9856474 * n) * D2R;
  const g = (357.528 + 0.9856003 * n) * D2R;
  const lambda = L + (1.915 * Math.sin(g) + 0.02 * Math.sin(2 * g)) * D2R;
  const eps = (23.439 - 0.0000004 * n) * D2R;
  return [Math.cos(lambda), Math.cos(eps) * Math.sin(lambda), Math.sin(eps) * Math.sin(lambda)];
}

export const gmst = (date) => sat.gstime(date);

export class IssOrbit {
  constructor() {
    this.satrec = null;
    this.source = 'Órbita aproximada';
    this.tleEpoch = null;
  }

  /**
   * Obtiene el TLE real de la ISS. CelesTrak responde 403 si se le pide lo mismo muy seguido, así que cada
   * navegador guarda el último TLE 3 h (localStorage) y, si CelesTrak falla, usa fuentes de respaldo.
   * Si todo falla se usa la órbita circular aproximada.
   */
  async loadTLE() {
    const KEY = 'iss-tle-v1';
    const TTL = 3 * 3600 * 1000;
    const apply = (l1, l2, label) => {
      const rec = sat.twoline2satrec(l1, l2);
      const test = sat.propagate(rec, new Date());
      if (!test || !test.position || typeof test.position.x !== 'number') return false;
      this.satrec = rec;
      this.source = label;
      return true;
    };
    const parseText = (txt) => {
      const lines = txt.split(/\r?\n/).map((l) => l.trim());
      const l1 = lines.find((l) => l.startsWith('1 25544'));
      const l2 = lines.find((l) => l.startsWith('2 25544'));
      return l1 && l2 ? [l1, l2] : null;
    };
    let cached = null;
    try { cached = JSON.parse(localStorage.getItem(KEY) || 'null'); } catch (_) { /* sin almacenamiento */ }
    if (cached && Date.now() - cached.t < TTL && apply(cached.l1, cached.l2, `TLE · ${cached.src} (caché)`)) return true;

    const sources = [
      { src: 'CelesTrak', url: 'https://celestrak.org/NORAD/elements/gp.php?CATNR=25544&FORMAT=tle', parse: parseText },
      { src: 'ARISS', url: 'https://live.ariss.org/iss.txt', parse: parseText },
      { src: 'tle.ivanstanojevic.me', url: 'https://tle.ivanstanojevic.me/api/tle/25544',
        parse: (txt) => { const j = JSON.parse(txt); return j.line1 && j.line2 ? [j.line1, j.line2] : null; } },
    ];
    for (const { src, url, parse } of sources) {
      try {
        const ctl = new AbortController();
        const timer = setTimeout(() => ctl.abort(), 6000);
        const res = await fetch(url, { signal: ctl.signal });
        clearTimeout(timer);
        if (!res.ok) continue;
        const pair = parse(await res.text());
        if (pair && apply(pair[0], pair[1], `TLE · ${src}`)) {
          try { localStorage.setItem(KEY, JSON.stringify({ t: Date.now(), l1: pair[0], l2: pair[1], src })); } catch (_) { /* ignorar */ }
          return true;
        }
      } catch (_) {
        /* sin red, CORS o límite de peticiones: probar la siguiente fuente */
      }
    }
    // todas fallaron: un TLE guardado de hace menos de 3 días sigue siendo bastante preciso
    if (cached && Date.now() - cached.t < 3 * 86400000 && apply(cached.l1, cached.l2, `TLE · ${cached.src} (antiguo)`)) return true;
    return false;
  }

  /** Estado orbital en ECI (km, km/s) */
  state(date) {
    if (this.satrec) {
      const pv = sat.propagate(this.satrec, date);
      if (pv && pv.position && pv.velocity && typeof pv.position.x === 'number') {
        return {
          pos: [pv.position.x, pv.position.y, pv.position.z],
          vel: [pv.velocity.x, pv.velocity.y, pv.velocity.z],
        };
      }
    }
    return this.circular(date);
  }

  circular(date) {
    const r = R_EARTH_KM + 420;
    const n = Math.sqrt(MU / (r * r * r));
    const t = date.getTime() / 1000;
    const M = n * t;
    const inc = 51.64 * D2R;
    const raan = (t / 86400) * -5.0 * D2R; // regresión nodal ~ -5°/día
    const cM = Math.cos(M), sM = Math.sin(M);
    const v = r * n;
    // plano orbital -> inclinación (eje x) -> RAAN (eje z)
    const p = [r * cM, r * sM * Math.cos(inc), r * sM * Math.sin(inc)];
    const q = [-v * sM, v * cM * Math.cos(inc), v * cM * Math.sin(inc)];
    const cr = Math.cos(raan), sr = Math.sin(raan);
    const rot = (a) => [a[0] * cr - a[1] * sr, a[0] * sr + a[1] * cr, a[2]];
    return { pos: rot(p), vel: rot(q) };
  }

  /** Latitud/longitud/altitud geodésicas para telemetría */
  geodetic(date, pos) {
    const g = sat.eciToGeodetic({ x: pos[0], y: pos[1], z: pos[2] }, sat.gstime(date));
    return {
      lat: sat.degreesLat(g.latitude),
      lon: sat.degreesLong(g.longitude),
      alt: g.height,
    };
  }
}
