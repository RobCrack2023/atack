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
