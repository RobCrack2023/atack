// Bóveda celeste real (NASA SVS Deep Star Maps 2020, coordenadas galácticas) + Sol + destellos de lente.
import * as THREE from 'three';

const skyVert = /* glsl */ `
varying vec3 vDir;
void main() {
  vDir = position;
  vec4 p = projectionMatrix * viewMatrix * vec4(position + cameraPosition, 1.0);
  gl_Position = p.xyww;                       // siempre al fondo
}`;

// El mapa está en coordenadas galácticas (l hacia la izquierda, centro galáctico en el centro de la imagen).
// Se convierte la dirección ECI (ecuatorial J2000) -> galáctica con la matriz estándar IAU.
const skyFrag = /* glsl */ `
uniform sampler2D tStars;
uniform float uExposure;
varying vec3 vDir;
const float PI = 3.14159265;
const mat3 EQ2GAL = mat3(
  -0.0548755604,  0.4941094279, -0.8676661490,
  -0.8734370902, -0.4448296300, -0.1980763734,
  -0.4838350155,  0.7469822445,  0.4559837762);
void main() {
  vec3 d = normalize(vDir);
  vec3 eci = vec3(d.x, -d.z, d.y);           // escena -> ECI
  vec3 g = EQ2GAL * eci;
  float l = atan(g.y, g.x);
  float b = asin(clamp(g.z, -1.0, 1.0));
  vec2 uvA = vec2(0.5 - l / (2.0 * PI), 0.5 + b / PI);
  vec2 uvB = vec2(fract(uvA.x + 0.5) - 0.5, uvA.y);   // evita la costura en el filtrado
  bool useA = fwidth(uvA.x) < fwidth(uvB.x);
  vec2 gx = useA ? dFdx(uvA) : dFdx(uvB);
  vec2 gy = useA ? dFdy(uvA) : dFdy(uvB);
  vec3 c = textureGrad(tStars, uvA, gx, gy).rgb;
  gl_FragColor = vec4(c * uExposure, 1.0);
}`;

export function createSky(starTexture) {
  starTexture.wrapS = THREE.RepeatWrapping;
  const mat = new THREE.ShaderMaterial({
    vertexShader: skyVert,
    fragmentShader: skyFrag,
    side: THREE.BackSide,
    depthWrite: false,
    depthTest: false,
    uniforms: { tStars: { value: starTexture }, uExposure: { value: 0.4 } },
  });
  const mesh = new THREE.Mesh(new THREE.SphereGeometry(1000, 64, 32), mat);
  mesh.frustumCulled = false;
  mesh.renderOrder = -1000;
  return mesh;
}

// Estrellas puntuales reales (catálogo HYG v4.1, mag <= 7, ~15.600): puntos nítidos con brillo y color (B-V) reales sobre el
// mapa de fondo, que por ser una imagen de 4K las deja borrosas al acercarse. No titilan (no hay atmósfera).
const starVert = /* glsl */ `
attribute float aMag;
attribute float aCi;
uniform float uScale;
uniform float uGain;
varying vec3 vCol;
void main() {
  vec4 p = projectionMatrix * viewMatrix * vec4(position + cameraPosition, 1.0);
  gl_Position = p.xyww;
  float flux = pow(10.0, -0.4 * aMag);                    // mag 0 = 1
  gl_PointSize = uScale * (1.5 + 3.0 * pow(flux, 0.30));
  float inten = (0.16 + 2.4 * pow(flux, 0.45)) * uGain;
  // color por B-V: azul (<0) -> blanco (~0.6) -> naranja (~1.4) -> rojo (>1.8)
  float t = clamp(aCi, -0.3, 2.0);
  vec3 cB = vec3(0.62, 0.74, 1.00), cW = vec3(1.00, 0.97, 0.92), cO = vec3(1.00, 0.72, 0.48), cR = vec3(1.00, 0.55, 0.34);
  vec3 c = t < 0.6 ? mix(cB, cW, smoothstep(-0.3, 0.6, t)) : (t < 1.4 ? mix(cW, cO, (t - 0.6) / 0.8) : mix(cO, cR, (t - 1.4) / 0.6));
  vCol = mix(vec3(1.0), c, 0.75) * inten;
}`;
const starFrag = /* glsl */ `
varying vec3 vCol;
void main() {
  vec2 c = gl_PointCoord * 2.0 - 1.0;
  float a = exp(-dot(c, c) * 3.2);
  gl_FragColor = vec4(vCol * a, 1.0);
}`;

/** Estrellas del catálogo (tex/stars.bin, ver tools/build_stars.py). Devuelve el objeto 3D; se rellena al terminar de cargar. */
export function createStars(url = 'tex/stars.bin') {
  const mat = new THREE.ShaderMaterial({
    vertexShader: starVert,
    fragmentShader: starFrag,
    blending: THREE.AdditiveBlending,
    transparent: false,      // se dibuja con el fondo (antes que la Tierra y la ISS) y no sobre ellas
    depthTest: false,
    depthWrite: false,
    uniforms: { uScale: { value: 1 }, uGain: { value: 2 } },
  });
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(new Float32Array(0), 3));
  const pts = new THREE.Points(geo, mat);
  pts.frustumCulled = false;
  pts.renderOrder = -999;
  pts.visible = false;
  fetch(url).then((r) => (r.ok ? r.arrayBuffer() : Promise.reject(new Error(`${url}: ${r.status}`)))).then((buf) => {
    const n = new DataView(buf).getUint32(0, true);
    const v = new DataView(buf, 4);
    const pos = new Float32Array(n * 3), mag = new Float32Array(n), ci = new Float32Array(n);
    for (let i = 0; i < n; i++) {
      const ra = (v.getUint16(i * 6, true) / 65535) * 2 * Math.PI;
      const dec = (v.getInt16(i * 6 + 2, true) / 32767) * (Math.PI / 2);
      mag[i] = v.getUint8(i * 6 + 4) / 20 - 2;
      ci[i] = v.getUint8(i * 6 + 5) / 100 - 0.5;
      const cd = Math.cos(dec);
      // ECI (ecuatorial J2000) -> escena: (x, y, z)_eci = (d.x, -d.z, d.y)_escena
      pos[i * 3] = cd * Math.cos(ra);
      pos[i * 3 + 1] = Math.sin(dec);
      pos[i * 3 + 2] = -cd * Math.sin(ra);
    }
    geo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
    geo.setAttribute('aMag', new THREE.BufferAttribute(mag, 1));
    geo.setAttribute('aCi', new THREE.BufferAttribute(ci, 1));
    pts.visible = true;
  }).catch((e) => console.warn('Estrellas puntuales no disponibles:', e.message));   // el fondo sigue funcionando sin ellas
  return {
    object: pts,
    /** Tamaño de los puntos en píxeles del buffer de dibujo */
    setViewport(pixelRatio, height) { mat.uniforms.uScale.value = pixelRatio * Math.min(1.5, Math.max(0.75, height / 800)); },
  };
}

function glowTexture(stops, size = 256) {
  const c = document.createElement('canvas');
  c.width = c.height = size;
  const g = c.getContext('2d');
  const grad = g.createRadialGradient(size / 2, size / 2, 0, size / 2, size / 2, size / 2);
  for (const [o, col] of stops) grad.addColorStop(o, col);
  g.fillStyle = grad;
  g.fillRect(0, 0, size, size);
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  return t;
}

/** El Sol: disco + halos (en la escena 3D, ocluidos por la Tierra con el z-buffer) */
export function createSun() {
  const D = 1500;                                  // distancia "infinita"
  const group = new THREE.Group();
  const mk = (tex, color, diameter, order) => {
    const m = new THREE.Sprite(new THREE.SpriteMaterial({
      map: tex, color, blending: THREE.AdditiveBlending, depthWrite: false, transparent: true, fog: false,
    }));
    m.scale.setScalar(diameter);
    m.renderOrder = order;
    group.add(m);
    return m;
  };
  const discTex = glowTexture([[0, '#fff'], [0.62, '#fff'], [0.72, 'rgba(255,255,255,0.35)'], [1, 'rgba(255,255,255,0)']]);
  const haloTex = glowTexture([[0, 'rgba(255,244,225,1)'], [0.08, 'rgba(255,225,180,0.55)'], [0.25, 'rgba(255,200,140,0.14)'], [0.6, 'rgba(255,190,130,0.03)'], [1, 'rgba(255,190,130,0)']]);
  const angular = (deg) => 2 * D * Math.tan((deg * Math.PI) / 360);
  mk(haloTex, new THREE.Color(1.6, 1.4, 1.1), angular(9), 10);
  mk(haloTex, new THREE.Color(2.0, 1.8, 1.4), angular(2.2), 11);
  mk(discTex, new THREE.Color(55, 50, 42), angular(0.56), 12);
  return {
    group,
    update(camPos, sunDir) { group.position.copy(camPos).addScaledVector(sunDir, D); },
  };
}

/** Destellos de lente en pantalla (capa 2D encima de la imagen final) */
export function createFlare() {
  const scene = new THREE.Scene();
  const cam = new THREE.OrthographicCamera(-1, 1, 1, -1, -1, 1);
  const ringTex = glowTexture([[0, 'rgba(255,255,255,0)'], [0.78, 'rgba(255,255,255,0)'], [0.9, 'rgba(255,255,255,0.9)'], [0.96, 'rgba(255,255,255,0.2)'], [1, 'rgba(255,255,255,0)']]);
  const discTex = glowTexture([[0, 'rgba(255,255,255,0.9)'], [0.5, 'rgba(255,255,255,0.45)'], [1, 'rgba(255,255,255,0)']]);
  const ghosts = [
    { t: 1.0, s: 0.10, tex: discTex, c: [1.0, 0.85, 0.6], a: 0.18 },   // en el Sol
    { t: 0.55, s: 0.07, tex: discTex, c: [0.5, 0.8, 1.0], a: 0.16 },
    { t: 0.25, s: 0.14, tex: ringTex, c: [1.0, 0.7, 0.4], a: 0.12 },
    { t: -0.35, s: 0.09, tex: discTex, c: [0.7, 1.0, 0.7], a: 0.14 },
    { t: -0.7, s: 0.22, tex: ringTex, c: [0.5, 0.7, 1.0], a: 0.10 },
    { t: -1.1, s: 0.12, tex: discTex, c: [1.0, 0.6, 0.4], a: 0.12 },
  ].map((g) => {
    const m = new THREE.Sprite(new THREE.SpriteMaterial({
      map: g.tex, color: new THREE.Color(...g.c), blending: THREE.AdditiveBlending,
      depthTest: false, depthWrite: false, transparent: true, toneMapped: false, opacity: 0,
    }));
    scene.add(m);
    return { ...g, m };
  });
  return {
    scene, cam,
    /** sunNdc: posición del Sol en NDC; strength 0..1 */
    update(sunNdc, strength, aspect) {
      cam.left = -aspect; cam.right = aspect; cam.updateProjectionMatrix();
      const off = Math.hypot(sunNdc.x, sunNdc.y);
      const fade = strength * Math.max(0, 1 - off * 0.55);
      for (const g of ghosts) {
        g.m.visible = fade > 0.002;
        g.m.position.set(sunNdc.x * g.t * aspect, sunNdc.y * g.t, 0);
        g.m.scale.setScalar(g.s * (1 + off * 0.8));
        g.m.material.opacity = g.a * fade;
      }
    },
  };
}
