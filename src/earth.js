// Tierra: superficie (día/noche, océanos, relieve real + detalle procedural), nubes con sombras y atmósfera por dispersión.
// Unidades de escena: 1 unidad = 1000 km. Origen flotante: la ISS está siempre en (0,0,0).
import * as THREE from 'three';

export const EARTH_R = 6.371;
export const ATM_TOP_KM = 100;

const LOG_VERT_PARS = /* glsl */ `#include <common>\n#include <logdepthbuf_pars_vertex>`;
const LOG_VERT = /* glsl */ `#include <logdepthbuf_vertex>`;
const LOG_FRAG_PARS = /* glsl */ `#include <common>\n#include <logdepthbuf_pars_fragment>`;
const LOG_FRAG = /* glsl */ `#include <logdepthbuf_fragment>`;

const baseVert = /* glsl */ `
${LOG_VERT_PARS}
varying vec2 vUv;
varying vec3 vWPos;
varying vec3 vWNormal;
varying vec3 vLocal;
void main() {
  vUv = uv;
  vLocal = position;                         // posición en el marco de la Tierra (gira con ella)
  vec4 wp = modelMatrix * vec4(position, 1.0);
  vWPos = wp.xyz;
  vWNormal = normalize(mat3(modelMatrix) * normal);
  gl_Position = projectionMatrix * viewMatrix * wp;
  ${LOG_VERT}
}`;

// Utilidades compartidas: ruido 3D (sin costuras, sobre la esfera) y conversión dirección -> UV equirectangular
const noiseGlsl = /* glsl */ `
#define CLOUD_F0 700.0   // frecuencia base del detalle de nubes: más baja = formas grandes dominan, sin celdas visibles de ~8 px
float hash13(vec3 p) {
  p = fract(p * 0.1031);
  p += dot(p, p.zyx + 31.32);
  return fract((p.x + p.y) * p.z);
}
float vnoise(vec3 x) {
  vec3 i = floor(x), f = fract(x);
  f = f * f * (3.0 - 2.0 * f);
  return mix(mix(mix(hash13(i), hash13(i + vec3(1,0,0)), f.x), mix(hash13(i + vec3(0,1,0)), hash13(i + vec3(1,1,0)), f.x), f.y),
             mix(mix(hash13(i + vec3(0,0,1)), hash13(i + vec3(1,0,1)), f.x), mix(hash13(i + vec3(0,1,1)), hash13(i + vec3(1,1,1)), f.x), f.y), f.z);
}
// fBm que solo suma octavas que la pantalla puede resolver (pix = tamaño de píxel en la esfera unitaria)
float fbm(vec3 p, float pix, float f0) {
  float a = 0.0, w = 0.5, f = f0;
  // rotación del dominio en cada octava: el ruido de valor tiene celdas alineadas con los ejes y se vería como una retícula
  const mat3 ROT = mat3(0.00, 0.80, 0.60, -0.80, 0.36, -0.48, -0.60, -0.48, 0.64);
  for (int i = 0; i < 5; i++) {
    float fade = 1.0 - smoothstep(0.18, 0.5, pix * f);
    a += w * fade * (vnoise(p * f) - 0.5);
    p = ROT * p;
    w *= 0.5; f *= 2.13;
  }
  return a;
}
vec2 dirToUv(vec3 p) {
  float phi = atan(p.z, -p.x);
  if (phi < 0.0) phi += 6.2831853;
  return vec2(phi / 6.2831853, 1.0 - acos(clamp(p.y, -1.0, 1.0)) / 3.14159265);
}
// punto del que proyecta su sombra / hacia el Sol a la altura de las nubes (~10 km)
vec3 towardSun(vec3 P, vec3 Ll, float height) {
  float geo = dot(P, Ll);
  vec3 Lh = Ll - P * geo;
  float lh = length(Lh);
  if (lh < 1e-4) return P;
  Lh /= lh;
  return normalize(P + Lh * (height * min(lh / max(geo, 0.12), 4.0)));
}
`;

// Parche de imagen satelital reciente (NASA GIBS) alrededor de la ISS
const patchGlsl = /* glsl */ `
uniform sampler2D tPatch;
uniform vec4  uPatchBox;     // lonMin, latMin, lonSpan, latSpan (rad)
uniform float uPatchOn;
vec2 patchCoord(vec3 P) {
  float phi = atan(P.z, -P.x);
  float lon = phi < 0.0 ? phi + 3.14159265 : phi - 3.14159265;
  float lat = asin(clamp(P.y, -1.0, 1.0));
  return vec2((lon - uPatchBox.x) / uPatchBox.z, (lat - uPatchBox.y) / uPatchBox.w);
}
float patchEdge(vec2 pc) {
  vec2 e = min(pc, 1.0 - pc);
  return smoothstep(0.0, 0.07, min(e.x, e.y));
}
`;

// ───────────────────────────── Superficie ─────────────────────────────
const surfaceFrag = /* glsl */ `
${LOG_FRAG_PARS}
uniform sampler2D tDay, tNight, tData;   // tData: R = relieve, G = tierra(1)/océano(0), B = nubes
uniform vec3  uSunDir;     // dirección al Sol (mundo)
uniform vec3  uSunLocal;   // dirección al Sol en el marco de la Tierra
uniform float uSunE;       // irradiancia solar (la misma que ilumina la ISS)
uniform float uBump;
varying vec2 vUv;
varying vec3 vWPos;
varying vec3 vWNormal;
varying vec3 vLocal;
${noiseGlsl}
${patchGlsl}

void main() {
  ${LOG_FRAG}
  vec3 N0 = normalize(vWNormal);
  vec3 V  = normalize(cameraPosition - vWPos);
  vec3 L  = normalize(uSunDir);
  vec3 P  = normalize(vLocal);
  vec3 Ll = normalize(uSunLocal);

  vec4 data = texture2D(tData, vUv);
  float land = smoothstep(0.35, 0.65, data.g);
  vec3 albedo = texture2D(tDay, vUv).rgb;
  vec3 lights = texture2D(tNight, vUv).rgb;
  float cloud = data.b;

  // imagen satelital reciente (VIIRS/MODIS vía NASA GIBS): reemplaza al mapa base cerca de la ISS
  vec2 pcoord = patchCoord(P);
  float pw = patchEdge(pcoord) * uPatchOn;
  vec3 pv = texture2D(tPatch, clamp(pcoord, 0.0, 1.0)).rgb;
  float plum = dot(pv, vec3(0.2126, 0.7152, 0.0722));
  pw *= smoothstep(0.002, 0.02, plum);                              // negro = sin datos: se mantiene el mapa base
  float water = (1.0 - smoothstep(0.03, 0.10, plum)) * smoothstep(-0.004, 0.01, pv.b - max(pv.r, pv.g * 0.85));
  vec3 oceanFill = mix(vec3(0.006, 0.060, 0.145), albedo, 1.0 - land);   // el océano conserva el color del mapa base
  vec3 pcol = mix(pv * 1.08, oceanFill, water);
  float cloudP = smoothstep(0.28, 0.62, min(pv.r, min(pv.g, pv.b)));
  albedo = mix(albedo, pcol, pw);
  land = mix(land, 1.0 - water, pw);
  cloud = mix(cloud, cloudP, pw);
  float ocean = 1.0 - land;

  // detalle fino procedural (solo aparece al acercarse: se desvanece cuando el píxel no lo resuelve)
  float pix = length(dFdx(P)) + length(dFdy(P));
  float dtl = fbm(P, pix, 2600.0);
  float rough = smoothstep(0.02, 0.35, data.r);              // montañas más rugosas
  albedo *= 1.0 + dtl * mix(0.35, 1.0, rough) * land * (1.0 - 0.6 * smoothstep(0.55, 0.9, dot(albedo, vec3(0.33)))) * (1.0 - 0.6 * pw);

  // relieve: elevación real (GEBCO) + microrelieve procedural, por derivadas de pantalla
  vec2 dUx = dFdx(vUv), dUy = dFdy(vUv);
  if (abs(dUx.x) > 0.5) dUx = vec2(0.0);
  if (abs(dUy.x) > 0.5) dUy = vec2(0.0);
  // Cerca de la superficie un solo píxel cae dentro de un texel: la diferencia entre dos muestras de una textura bilineal da una
  // pendiente CONSTANTE por texel (teselas de ~10 px sobre el terreno). Allí se usa la pendiente por diferencias centrales anchas
  // (continua) proyectada a la pantalla; al alejarse (píxel >= texel) se mantiene la diferencia directa, que ya promedia el píxel.
  vec2 eT = vec2(4.0 / 8192.0, 4.0 / 4096.0);   // 4 texels: promedia el periodo de los bloques JPEG de 8 px del canal de relieve
  float hxu = texture2D(tData, vUv + vec2(eT.x, 0.0)).r - texture2D(tData, vUv - vec2(eT.x, 0.0)).r;
  float hyv = texture2D(tData, vUv + vec2(0.0, eT.y)).r - texture2D(tData, vUv - vec2(0.0, eT.y)).r;
  vec2 gUV = vec2(hxu / (2.0 * eT.x), hyv / (2.0 * eT.y));
  float hxS = dot(gUV, dUx), hyS = dot(gUV, dUy);
  float hxD = texture2D(tData, vUv + dUx).r - data.r;
  float hyD = texture2D(tData, vUv + dUy).r - data.r;
  float texelPx = max(length(dUx * vec2(8192.0, 4096.0)), length(dUy * vec2(8192.0, 4096.0)));
  float useD = smoothstep(0.6, 1.6, texelPx);
  float hx = mix(hxS, hxD, useD);
  float hy = mix(hyS, hyD, useD);
  float dx = fbm(P + dFdx(P), pix, 2600.0) - dtl;
  float dy = fbm(P + dFdy(P), pix, 2600.0) - dtl;
  float snowSmooth = 1.0 - 0.7 * smoothstep(0.55, 0.85, dot(albedo, vec3(0.33)));   // la nieve es lisa: sin microrelieve (a Sol rasante parecía empedrado)
  hx = clamp(hx, -0.006, 0.006) * land + dx * 0.0018 * land * (0.4 + rough) * snowSmooth;   // el límite evita el 'acantilado' en la costa
  hy = clamp(hy, -0.006, 0.006) * land + dy * 0.0018 * land * (0.4 + rough) * snowSmooth;
  vec3 sx = dFdx(vWPos), sy = dFdy(vWPos);
  vec3 r1 = cross(sy, N0), r2 = cross(N0, sx);
  float det = dot(sx, r1);
  vec3 grad = sign(det) * (hx * r1 + hy * r2);
  vec3 N = normalize(abs(det) * N0 - uBump * grad);

  float geo = dot(N0, L);
  float ndl = max(dot(N, L), 0.0);
  float dayMask = smoothstep(-0.03, 0.10, geo);

  // el Sol se enrojece cerca del terminador (más masa de aire)
  vec3 sunCol = mix(vec3(1.0, 0.40, 0.14), vec3(1.0, 0.97, 0.93), smoothstep(0.0, 0.30, geo));

  // sombra proyectada por las nubes (desplazada hacia el Sol según la altura de la nube)
  // Se usa la MISMA densidad que la capa visible de nubes (mapa + detalle fino fbm y el mismo umbral): así la sombra tiene la
  // forma de la nube que la proyecta y no se ven los píxeles del mapa (~10 km) ni sus bloques JPEG. textureLod evita la costura del UV.
  vec3 Ps = towardSun(P, Ll, 0.0016);
  float dShadow = textureLod(tData, dirToUv(Ps), 0.0).b + fbm(Ps, pix, CLOUD_F0) * 0.5;
  float cShadow = smoothstep(0.34, 0.80, dShadow);
  float cloudShadow = mix(1.0 - 0.55 * cShadow, 1.0, pw);   // en el parche las sombras ya están en la foto

  vec3 diffuse = albedo * 0.82 / 3.14159265 * uSunE * ndl * sunCol * dayMask * cloudShadow;

  // brillo del Sol en el océano (GGX) y reflejo del cielo a ángulos rasantes
  vec3 H = normalize(L + V);
  float nh = max(dot(N0, H), 0.0);
  float a2 = pow(0.28, 4.0);
  float dd = nh * nh * (a2 - 1.0) + 1.0;
  float D = a2 / (3.14159265 * dd * dd);
  float F = 0.02 + 0.98 * pow(1.0 - max(dot(V, H), 0.0), 5.0);
  float clear = 1.0 - smoothstep(0.2, 0.9, cloud);
  vec3 spec = vec3(D * F * 0.25) * uSunE * max(geo, 0.0) * dayMask * sunCol * ocean * clear;
  float fr = 0.02 + 0.98 * pow(1.0 - max(dot(N0, V), 0.0), 5.0);
  vec3 skyRefl = vec3(0.10, 0.18, 0.36) * fr * ocean * dayMask * uSunE * 0.18 * cloudShadow;

  // luces de ciudades en el lado nocturno, tapadas por nubes densas
  float nightMask = 1.0 - smoothstep(-0.10, 0.06, geo);
  float ll = dot(lights, vec3(0.30, 0.59, 0.11));
  vec3 city = mix(lights, ll * vec3(1.0, 0.72, 0.42), 0.75) * 1.9 * nightMask * (1.0 - 0.8 * smoothstep(0.35, 0.95, cloud));

  // resplandor crepuscular y luz ambiente nocturna muy tenue
  float twi = exp(-pow(geo / 0.12, 2.0));
  vec3 twilight = vec3(0.9, 0.38, 0.16) * twi * 0.010;
  vec3 ambient = albedo * 0.0035;

  gl_FragColor = vec4(diffuse + spec + skyRefl + city + twilight + ambient, 1.0);
}`;

// ───────────────────────────── Nubes ─────────────────────────────
const cloudFrag = /* glsl */ `
${LOG_FRAG_PARS}
uniform sampler2D tData;
uniform vec3  uSunDir;
uniform vec3  uSunLocal;
uniform float uSunE;
varying vec2 vUv;
varying vec3 vWPos;
varying vec3 vWNormal;
varying vec3 vLocal;
${noiseGlsl}
${patchGlsl}
void main() {
  ${LOG_FRAG}
  vec3 N = normalize(vWNormal);
  vec3 L = normalize(uSunDir);
  vec3 P = normalize(vLocal);
  vec3 Ll = normalize(uSunLocal);
  float pix = length(dFdx(P)) + length(dFdy(P));

  float dens = texture2D(tData, vUv).b;
  dens += fbm(P, pix, CLOUD_F0) * 0.5;                         // bordes y estructura fina de las nubes
  float alpha = smoothstep(0.34, 0.80, dens);
  vec2 pcoord = patchCoord(P);
  float pw = patchEdge(pcoord) * uPatchOn;
  vec3 pv = texture2D(tPatch, clamp(pcoord, 0.0, 1.0)).rgb;
  pw *= smoothstep(0.002, 0.02, dot(pv, vec3(0.2126, 0.7152, 0.0722)));
  alpha *= 1.0 - 0.97 * pw;                                   // las nubes reales de la foto reemplazan a las sintéticas

  // sombreado volumétrico: las caras hacia el Sol (menos densidad entre la nube y el Sol) brillan más
  float densS = textureLod(tData, dirToUv(towardSun(P, Ll, 0.006)), 1.0).b;
  float shade = clamp(1.05 - (densS - dens) * 1.1, 0.5, 1.15);

  float geo = dot(N, L);
  float day = smoothstep(-0.05, 0.20, geo);
  vec3 sunCol = mix(vec3(1.0, 0.42, 0.16), vec3(1.0, 0.98, 0.95), smoothstep(0.0, 0.30, geo));
  float lit = max(geo, 0.0) * 0.85 + 0.15 * day;             // dispersión múltiple: se iluminan algo más allá del terminador
  vec3 col = vec3(0.80) / 3.14159265 * uSunE * lit * sunCol * day * shade;
  col += vec3(0.0025);
  gl_FragColor = vec4(col, alpha * 0.88);
}`;

// ───────────────────────────── Atmósfera ─────────────────────────────
// Dispersión simple Rayleigh + Mie (Nishita), calculada en km con el centro de la Tierra como origen.
const atmFrag = /* glsl */ `
${LOG_FRAG_PARS}
uniform vec3  uSunDir;
uniform vec3  uCenter;        // centro de la Tierra en coordenadas de escena
uniform float uPlanetR;       // km
uniform float uAtmR;          // km
uniform float uSunI;
varying vec3 vWPos;

const vec3  BETA_R = vec3(5.8e-3, 13.5e-3, 33.1e-3);  // 1/km
const float BETA_M = 21e-3;                          // 1/km
const float H_R = 7.994;                             // km
const float H_M = 1.2;                               // km
const float G   = 0.76;

vec2 raySphere(vec3 ro, vec3 rd, float r) {
  float b = dot(ro, rd);
  float c = dot(ro, ro) - r * r;
  float d = b * b - c;
  if (d < 0.0) return vec2(1e9, -1e9);
  d = sqrt(d);
  return vec2(-b - d, -b + d);
}

void main() {
  ${LOG_FRAG}
  vec3 ro = (cameraPosition - uCenter) * 1000.0;       // km
  vec3 rd = normalize(vWPos - cameraPosition);
  vec3 L  = normalize(uSunDir);

  vec2 atm = raySphere(ro, rd, uAtmR);
  if (atm.y < 0.0) discard;
  vec2 pl = raySphere(ro, rd, uPlanetR);
  float t0 = max(atm.x, 0.0);
  float t1 = atm.y;
  if (pl.x > 0.0 && pl.x < 1e8) t1 = min(t1, pl.x);
  if (t1 <= t0) discard;

  const int NV = 20;
  const int NL = 8;
  float ds = (t1 - t0) / float(NV);
  float optR = 0.0, optM = 0.0;
  vec3 sumR = vec3(0.0), sumM = vec3(0.0);

  for (int i = 0; i < NV; i++) {
    vec3 p = ro + rd * (t0 + ds * (float(i) + 0.5));
    float h = length(p) - uPlanetR;
    float hr = exp(-h / H_R) * ds;
    float hm = exp(-h / H_M) * ds;
    optR += hr; optM += hm;

    vec2 la = raySphere(p, L, uAtmR);
    float dsl = la.y / float(NL);
    float lR = 0.0, lM = 0.0;
    bool blocked = false;
    for (int j = 0; j < NL; j++) {
      vec3 q = p + L * dsl * (float(j) + 0.5);
      float hq = length(q) - uPlanetR;
      if (hq < 0.0) { blocked = true; break; }
      lR += exp(-hq / H_R) * dsl;
      lM += exp(-hq / H_M) * dsl;
    }
    if (!blocked) {
      vec3 tau = BETA_R * (optR + lR) + BETA_M * 1.1 * (optM + lM);
      vec3 att = exp(-tau);
      sumR += att * hr;
      sumM += att * hm;
    }
  }

  float mu = dot(rd, L);
  float phaseR = 3.0 / (16.0 * PI) * (1.0 + mu * mu);
  float g2 = G * G;
  float phaseM = 3.0 / (8.0 * PI) * ((1.0 - g2) * (1.0 + mu * mu)) / ((2.0 + g2) * pow(1.0 + g2 - 2.0 * G * mu, 1.5));

  vec3 col = uSunI * (sumR * BETA_R * phaseR + sumM * BETA_M * phaseM);
  gl_FragColor = vec4(col, 1.0);
}`;

const Y_AXIS = new THREE.Vector3(0, 1, 0);

export function createEarth({ renderer, loadTexture, sunE }) {
  const aniso = renderer.capabilities.getMaxAnisotropy();
  const color = (url) => loadTexture(url, true, aniso);
  const data = (url) => loadTexture(url, false, aniso);

  const tDay = color('tex/earth_day_8k.jpg');
  const tNight = color('tex/earth_night_6k.jpg');
  const tData = data('tex/earth_data_8k.jpg');

  const patchTex = new THREE.DataTexture(new Uint8Array([0, 0, 0, 255]), 1, 1);
  patchTex.needsUpdate = true;
  const patchBox = new THREE.Vector4(0, 0, 1, 1);

  const group = new THREE.Group();   // se coloca en -posición_ISS y gira con el GMST
  const geo = new THREE.SphereGeometry(EARTH_R, 256, 128);

  const surfaceMat = new THREE.ShaderMaterial({
    vertexShader: baseVert,
    fragmentShader: surfaceFrag,
    uniforms: {
      tDay: { value: tDay }, tNight: { value: tNight }, tData: { value: tData },
      uSunDir: { value: new THREE.Vector3(1, 0, 0) },
      uSunE: { value: sunE },
      uSunLocal: { value: new THREE.Vector3(1, 0, 0) },
      uBump: { value: 0.03 },
      tPatch: { value: patchTex }, uPatchBox: { value: patchBox }, uPatchOn: { value: 0 },
    },
  });
  const surface = new THREE.Mesh(geo, surfaceMat);
  group.add(surface);

  const cloudMat = new THREE.ShaderMaterial({
    vertexShader: baseVert,
    fragmentShader: cloudFrag,
    transparent: true,
    depthWrite: false,
    uniforms: {
      tData: { value: tData },
      uSunDir: { value: new THREE.Vector3(1, 0, 0) },
      uSunLocal: { value: new THREE.Vector3(1, 0, 0) },
      uSunE: { value: sunE },
      tPatch: { value: patchTex }, uPatchBox: { value: patchBox }, uPatchOn: { value: 0 },
    },
  });
  const clouds = new THREE.Mesh(new THREE.SphereGeometry(EARTH_R * 1.0016, 256, 128), cloudMat);
  group.add(clouds);

  // La atmósfera vive fuera del grupo rotatorio: es esférica y no depende del giro de la Tierra.
  const atmMat = new THREE.ShaderMaterial({
    vertexShader: baseVert,
    fragmentShader: atmFrag,
    transparent: true,
    depthWrite: false,
    blending: THREE.AdditiveBlending,
    uniforms: {
      uSunDir: { value: new THREE.Vector3(1, 0, 0) },
      uCenter: { value: new THREE.Vector3() },
      uPlanetR: { value: EARTH_R * 1000 },
      uAtmR: { value: EARTH_R * 1000 + ATM_TOP_KM },
      uSunI: { value: 9.0 },
    },
  });
  const atmosphere = new THREE.Mesh(new THREE.SphereGeometry(EARTH_R + (ATM_TOP_KM + 25) / 1000, 192, 96), atmMat);
  atmosphere.renderOrder = 2;
  clouds.renderOrder = 1;

  const root = new THREE.Group();
  root.add(group);
  root.add(atmosphere);

  return {
    root,
    group,
    atmosphere,
    uniforms: { surface: surfaceMat.uniforms, clouds: cloudMat.uniforms, atm: atmMat.uniforms },
    setPatch(texture, box, on) {
      for (const u of [surfaceMat.uniforms, cloudMat.uniforms]) {
        u.tPatch.value = texture;
        u.uPatchBox.value.copy(box);
        u.uPatchOn.value = on;
      }
    },
    update({ sunDir, center, gmstAngle, cloudDrift }) {
      root.position.copy(center);
      group.rotation.y = gmstAngle;
      clouds.rotation.y = cloudDrift;
      surfaceMat.uniforms.uSunDir.value.copy(sunDir);
      cloudMat.uniforms.uSunDir.value.copy(sunDir);
      // el Sol visto desde el marco de la Tierra (para sombras de nubes); las nubes llevan su propio giro
      surfaceMat.uniforms.uSunLocal.value.copy(sunDir).applyAxisAngle(Y_AXIS, -gmstAngle);
      cloudMat.uniforms.uSunLocal.value.copy(sunDir).applyAxisAngle(Y_AXIS, -gmstAngle - cloudDrift);
      atmMat.uniforms.uSunDir.value.copy(sunDir);
      atmMat.uniforms.uCenter.value.copy(center);
    },
  };
}
