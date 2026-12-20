import * as THREE from 'three';
import { EffectComposer } from 'three/addons/postprocessing/EffectComposer.js';
import { RenderPass } from 'three/addons/postprocessing/RenderPass.js';
import { UnrealBloomPass } from 'three/addons/postprocessing/UnrealBloomPass.js';
import { OutputPass } from 'three/addons/postprocessing/OutputPass.js';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { DRACOLoader } from 'three/addons/loaders/DRACOLoader.js';

import { IssOrbit, eciToScene, sunDirectionECI, gmst, R_EARTH_KM } from './astro.js';
import { createEarth, EARTH_R } from './earth.js';
import { createSky, createStars, createSun, createFlare } from './sky.js';
import { GibsPatch } from './gibs.js';
import { createCupola, maxRadiusAt, Y_MIN, Y_MAX } from './cupola.js';

// ───────────── parámetros (útiles para compartir enlaces / pruebas) ─────────────
// ?t=2026-12-20T12:00:00Z  hora inicial · ?speed=0  pausa · ?cam=iss|wide|earth|cupola · ?d=&az=&el= cámara orbital · ?hud=0
const params = new URLSearchParams(location.search);
const SUN_E = 3 * Math.PI;                 // irradiancia solar común a la Tierra y a la ISS
const ISS_SPAN_KM = 0.109;                 // envergadura real de la ISS: 109 m

// ───────────── renderer ─────────────
const canvas = document.getElementById('scene');
const renderer = new THREE.WebGLRenderer({
  canvas, antialias: false, powerPreference: 'high-performance',
  logarithmicDepthBuffer: true,            // necesario: de 1 m a miles de km en la misma escena
});
renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
renderer.setSize(innerWidth, innerHeight, false);
renderer.toneMapping = THREE.ACESFilmicToneMapping;
renderer.toneMappingExposure = 0.8;
renderer.localClippingEnabled = true;       // recorte de la Cúpula exterior al entrar (ver cupola.js)
renderer.shadowMap.enabled = true;
renderer.shadowMap.type = THREE.PCFShadowMap;
renderer.shadowMap.autoUpdate = false;       // el modelo de la ISS tiene ~2 M de triángulos: las sombras se recalculan 1 de cada 3 cuadros
let frameNo = 0;

const scene = new THREE.Scene();
const camera = new THREE.PerspectiveCamera(45, innerWidth / innerHeight, 1e-6, 5000);
scene.add(camera);

// ───────────── carga ─────────────
const barFill = document.getElementById('bar-fill');
const loaderMsg = document.getElementById('loader-msg');
const manager = new THREE.LoadingManager();
manager.onProgress = (url, done, total) => {
  barFill.style.width = `${Math.round((done / total) * 100)}%`;
  loaderMsg.textContent = `Cargando ${url.split('/').pop()}`;
};
const texLoader = new THREE.TextureLoader(manager);
const loadTexture = (url, srgb, aniso = 8) => {
  const t = texLoader.load(url);
  t.colorSpace = srgb ? THREE.SRGBColorSpace : THREE.NoColorSpace;
  t.anisotropy = aniso;
  t.wrapS = THREE.RepeatWrapping;
  return t;
};

const orbit = new IssOrbit();
const tleReady = orbit.loadTLE();

// ───────────── escena ─────────────
const sky = createSky(loadTexture('tex/stars_4k.jpg', true, 8));
scene.add(sky);
const stars = createStars();
scene.add(stars.object);
stars.setViewport(renderer.getPixelRatio(), innerHeight);
const sun = createSun();
scene.add(sun.group);
const flare = createFlare();

const earth = createEarth({ renderer, loadTexture, sunE: SUN_E });
scene.add(earth.root);
const gibs = new GibsPatch(renderer);
if (params.get('gibs') === '0') gibs.enabled = false;

// Luces: Sol (con sombras sobre la propia estación), luz reflejada por la Tierra y un mínimo ambiental
const sunLight = new THREE.DirectionalLight(0xfff4e6, SUN_E);
sunLight.castShadow = true;
sunLight.shadow.mapSize.set(2048, 2048);
const sc = sunLight.shadow.camera;
sc.left = sc.bottom = -0.00008; sc.right = sc.top = 0.00008; sc.near = 0.00002; sc.far = 0.0002;
sunLight.shadow.bias = -0.0004;
sunLight.shadow.normalBias = 2e-7;
scene.add(sunLight, sunLight.target);
const earthshine = new THREE.DirectionalLight(0x78a6ff, 0);
scene.add(earthshine, earthshine.target);
scene.add(new THREE.AmbientLight(0x0b1220, 0.2));

// Entorno para reflejos y luz difusa de la Tierra (marco LVLH de la ISS: +X = cenit). La Tierra cubre ~140° bajo la estación.
const envScene = new THREE.Scene();
envScene.add(new THREE.Mesh(new THREE.SphereGeometry(10, 48, 24), new THREE.ShaderMaterial({
  side: THREE.BackSide, depthWrite: false,
  vertexShader: 'varying vec3 vD; void main(){ vD = position; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }',
  fragmentShader: `varying vec3 vD;
    void main(){
      float z = normalize(vD).x;                                   // componente hacia el cenit
      float earth = 1.0 - smoothstep(-0.37, -0.30, z);
      vec3 ground = mix(vec3(0.30, 0.50, 0.95), vec3(0.85, 0.92, 1.0), smoothstep(-1.0, -0.4, z) * 0.5);
      vec3 col = mix(vec3(0.002, 0.003, 0.006), ground * 0.9, earth);
      col += vec3(0.35, 0.60, 1.0) * 0.6 * exp(-abs(z + 0.33) * 40.0);   // halo de la atmósfera en el limbo
      gl_FragColor = vec4(col, 1.0);
    }`,
})));
const pmrem = new THREE.PMREMGenerator(renderer);
scene.environment = pmrem.fromScene(envScene, 0.02).texture;
scene.environmentIntensity = 0.6;
pmrem.dispose();

// ───────────── ISS ─────────────
const issRoot = new THREE.Group();   // orientación LVLH, siempre en el origen
scene.add(issRoot);
const issModel = new THREE.Group();
issRoot.add(issModel);
let issReady = false;

// Interior de la Cúpula (src/cupola.js). Va dentro de issRoot, en la posición real de la Cúpula en el modelo
// (medida sobre los vértices: lado nadir del nodo Tranquility), en metros del marco de la ISS: +X cenit, +Y vuelo, +Z estribor.
const CUPOLA_POS_M = [0.0, -4.88, -7.29];
const cupola = createCupola();
cupola.rig.position.set(...CUPOLA_POS_M.map((m) => m * 1e-6));
// ejes del rig: +X local = sentido de vuelo, +Y = cenit, +Z = babor (= −Z de la ISS)
cupola.rig.quaternion.setFromRotationMatrix(new THREE.Matrix4().makeBasis(
  new THREE.Vector3(0, 1, 0), new THREE.Vector3(1, 0, 0), new THREE.Vector3(0, 0, -1)));
issRoot.add(cupola.rig);
let cupolaShell = null;     // la Cúpula exterior del modelo: se oculta al estar dentro

const draco = new DRACOLoader(manager).setDecoderPath('draco/');
// Modelo: NASA 3D Resources «ISS (D) IGOAL» (con paneles iROSA, Nauka, Bishop…), optimizado a ~12 MB.
// En el GLB: cenit = +Y, proa = −X, estribor = +Z, armadura de 108,5 m a lo largo de Z.
new GLTFLoader(manager).setDRACOLoader(draco).load('models/iss.glb', (gltf) => {
  const model = gltf.scene;
  model.updateMatrixWorld(true);
  const box = new THREE.Box3();
  model.traverse((o) => { if (o.isMesh) box.expandByObject(o); });
  const size = box.getSize(new THREE.Vector3());
  const center = box.getCenter(new THREE.Vector3());
  const s = (ISS_SPAN_KM / 1000) / size.z;       // la armadura (eje Z del GLB) mide 108,5 m
  model.position.copy(center).multiplyScalar(-1);
  const holder = new THREE.Group();
  holder.add(model);
  holder.rotation.z = -Math.PI / 2;               // GLB → marco de la escena: X = cenit, Y = vuelo, Z = estribor
  holder.scale.setScalar(s);
  model.traverse((o) => {
    if (!o.isMesh) return;
    o.castShadow = o.receiveShadow = true;
    const m = o.material;
    m.envMapIntensity = 1;
    m.roughness = Math.max(m.roughness, 0.3);
    // recorte del volumen de la Cúpula mientras se está dentro (planos "lejanos" = sin efecto afuera)
    m.clippingPlanes = cupola.clipPlanes; m.clipIntersection = true; m.clipShadows = true;
  });
  issModel.add(holder);
  cupolaShell = model.getObjectByName('Cupola');
  issReady = true;
  window.__iss = { box, size, center, s };
});

// ───────────── post-proceso ─────────────
const rt = new THREE.WebGLRenderTarget(innerWidth, innerHeight, { type: THREE.HalfFloatType, samples: 4 });
const composer = new EffectComposer(renderer, rt);
composer.setPixelRatio(renderer.getPixelRatio());
composer.setSize(innerWidth, innerHeight);
composer.addPass(new RenderPass(scene, camera));
const bloom = new UnrealBloomPass(new THREE.Vector2(innerWidth, innerHeight), 0.28, 0.6, 2.2);
composer.addPass(bloom);
composer.addPass(new OutputPass());

// ───────────── cámara ─────────────
const VIEWS = {
  iss:    { kind: 'orbit', frame: 'lvlh',  target: 'iss',   dist: 0.00022, az: 2.35, el: 0.38, min: 0.00003, max: 0.05, fov: 45 },
  wide:   { kind: 'orbit', frame: 'lvlh',  target: 'iss',   dist: 1.6,     az: 2.5,  el: 0.30, min: 0.02,    max: 80,   fov: 42 },
  earth:  { kind: 'orbit', frame: 'world', target: 'earth', dist: 24,      az: 0.6,  el: 0.35, min: 7.2,     max: 150,  fov: 38 },
  cupola: { kind: 'look',  fov: 78 },
};
let viewName = 'iss';
const cam = {
  az: 2.35, el: 0.38, dist: 0.00022, azT: 2.35, elT: 0.38, distT: 0.00022, yaw: 0, pitch: 0, yawT: 0, pitchT: 0,
  pos: new THREE.Vector3(), vel: new THREE.Vector3(),      // dentro de la Cúpula: posición (m) y velocidad (m/s) en el marco del rig
};
const keys = new Set();
const NEAR_OUT = 1e-6, NEAR_IN = 1e-8;                      // plano cercano: 1 m afuera, 1 cm dentro de la Cúpula

// Sombras: afuera cubren toda la ISS (±80 m); dentro de la Cúpula se cierran a ±6 m alrededor de ella (~6 mm por texel)
const SHADOW_OUT = { half: 0.00008, near: 0.00002, far: 0.0002, bias: -0.0004, normalBias: 2e-7 };
const SHADOW_IN = { half: 0.000006, near: 0.00008, far: 0.00012, bias: -0.00005, normalBias: 3e-9 };
function setShadowMode(inside) {
  const s = inside ? SHADOW_IN : SHADOW_OUT;
  sc.left = sc.bottom = -s.half; sc.right = sc.top = s.half; sc.near = s.near; sc.far = s.far;
  sc.updateProjectionMatrix();
  sunLight.shadow.bias = s.bias;
  sunLight.shadow.normalBias = s.normalBias;
}

// marco orbital local (LVLH): up = cenit, fwd = velocidad, h = normal al plano orbital
const F = { up: new THREE.Vector3(0, 1, 0), fwd: new THREE.Vector3(1, 0, 0), h: new THREE.Vector3(0, 0, 1) };
const WORLD_FRAME = { up: new THREE.Vector3(0, 1, 0), fwd: new THREE.Vector3(1, 0, 0), h: new THREE.Vector3(0, 0, 1) };

const hintEl = document.getElementById('hint');
const fadeEl = Object.assign(document.createElement('div'), {});
Object.assign(fadeEl.style, { position: 'fixed', inset: 0, background: '#000', opacity: 0, pointerEvents: 'none', transition: 'opacity .28s', zIndex: 5 });
document.body.appendChild(fadeEl);

function setView(name, instant = false) {
  const instantView = instant;
  const apply = () => {
    viewName = name;
    const v = VIEWS[name];
    camera.fov = v.fov; camera.updateProjectionMatrix();
    if (v.kind === 'orbit') {
      const q = (k, d) => (instantView && params.has(k) && Number.isFinite(+params.get(k)) ? +params.get(k) : d);   // ?d= ?az= ?el= solo al abrir
      const az = q('az', v.az), el = q('el', v.el), dist = q('d', v.dist);
      Object.assign(cam, { az, el, dist, azT: az, elT: el, distT: dist });
      if (name === 'earth') { // empezar mirando el lado iluminado
        cam.az = cam.azT = Math.atan2(sunDir.z, sunDir.x) + 0.7;
        cam.el = cam.elT = 0.3;
      }
    } else {
      Object.assign(cam, { yaw: 0, pitch: -0.55, yawT: 0, pitchT: -0.55 });
      cam.pos.set(0, -0.8, 0); cam.vel.set(0, 0, 0);
    }
    // interior de la Cúpula: se muestra solo cuando la cámara está dentro (la cáscara exterior se oculta)
    const inside = name === 'cupola';
    cupola.setActive(inside);
    if (cupolaShell) cupolaShell.visible = !inside;
    camera.near = inside ? NEAR_IN : NEAR_OUT;
    camera.updateProjectionMatrix();
    setShadowMode(inside);
    hintEl.hidden = !inside || params.get('hud') === '0';
    document.querySelectorAll('#cams button').forEach((b) => b.classList.toggle('on', b.dataset.cam === name));
  };
  if (instant) return apply();
  fadeEl.style.opacity = 1;
  setTimeout(() => { apply(); fadeEl.style.opacity = 0; }, 290);
}

// entrada: arrastrar = orbitar/mirar, rueda y pellizco = zoom
const pointers = new Map();
let pinchBase = 0;
canvas.addEventListener('pointerdown', (e) => { canvas.setPointerCapture(e.pointerId); pointers.set(e.pointerId, [e.clientX, e.clientY]); pinchBase = 0; });
canvas.addEventListener('pointerup', (e) => pointers.delete(e.pointerId));
canvas.addEventListener('pointercancel', (e) => pointers.delete(e.pointerId));
canvas.addEventListener('pointermove', (e) => {
  const prev = pointers.get(e.pointerId);
  if (!prev) return;
  const dx = e.clientX - prev[0], dy = e.clientY - prev[1];
  pointers.set(e.pointerId, [e.clientX, e.clientY]);
  if (pointers.size === 2) {
    const [a, b] = [...pointers.values()];
    const d = Math.hypot(a[0] - b[0], a[1] - b[1]);
    if (pinchBase) zoom(pinchBase / d);
    pinchBase = d;
    return;
  }
  const k = camera.fov / 45;
  if (VIEWS[viewName].kind === 'orbit') {
    cam.azT -= dx * 0.005; cam.elT = THREE.MathUtils.clamp(cam.elT + dy * 0.005, -1.5, 1.5);
  } else {
    cam.yawT -= dx * 0.0035 * k; cam.pitchT = THREE.MathUtils.clamp(cam.pitchT - dy * 0.0035 * k, -1.55, 1.55);
  }
});
// flotar dentro de la Cúpula: WASD / flechas (adelante, atrás, lados), Espacio o E (sube hacia el nodo), C o Q (baja hacia la ventana)
addEventListener('keydown', (e) => { if (!e.ctrlKey && !e.metaKey && !e.altKey) { keys.add(e.code); if (viewName === 'cupola' && e.code === 'Space') e.preventDefault(); } });
addEventListener('keyup', (e) => keys.delete(e.code));
addEventListener('blur', () => keys.clear());
canvas.addEventListener('wheel', (e) => { e.preventDefault(); zoom(Math.exp(e.deltaY * 0.0012)); }, { passive: false });
function zoom(f) {
  const v = VIEWS[viewName];
  if (v.kind === 'orbit') cam.distT = THREE.MathUtils.clamp(cam.distT * f, v.min, v.max);
  else { camera.fov = THREE.MathUtils.clamp(camera.fov * f, 20, 95); camera.updateProjectionMatrix(); }
}

// ───────────── tiempo ─────────────
let simMs = params.get('t') ? Date.parse(params.get('t')) : Date.now();
if (Number.isNaN(simMs)) simMs = Date.now();
let speed = params.has('speed') ? Number(params.get('speed')) : 10;
const setSpeed = (s) => {
  speed = s;
  document.querySelectorAll('#speeds button').forEach((b) => b.classList.toggle('on', Number(b.dataset.speed) === s));
};
document.querySelectorAll('#speeds button').forEach((b) => b.addEventListener('click', () => setSpeed(Number(b.dataset.speed))));
document.getElementById('btn-live').addEventListener('click', () => { simMs = Date.now(); setSpeed(1); });
document.getElementById('btn-fs').addEventListener('click', () => {
  if (document.fullscreenElement) document.exitFullscreen(); else document.documentElement.requestFullscreen?.();
});
document.querySelectorAll('#cams button').forEach((b) => b.addEventListener('click', () => setView(b.dataset.cam)));
setSpeed(speed);
if (params.get('hud') === '0') document.querySelectorAll('header,aside,nav,footer').forEach((e) => (e.style.display = 'none'));

// ───────────── bucle ─────────────
const sunDir = new THREE.Vector3(1, 0, 0);
const issPos = new THREE.Vector3();
const cupolaWorld = new THREE.Vector3(), _fv = new THREE.Vector3(), _rv = new THREE.Vector3(), _eul = new THREE.Euler();
const _v = new THREE.Vector3(), _m = new THREE.Matrix4(), _q = new THREE.Quaternion(), _q2 = new THREE.Quaternion();
const marker = document.getElementById('marker');
const el = (id) => document.getElementById(id);
const tel = { lat: el('t-lat'), lon: el('t-lon'), alt: el('t-alt'), vel: el('t-vel'), sun: el('t-sun'), src: el('t-src'), img: el('t-img'), utc: el('utc'), local: el('local') };
// Hora local del navegador (zona horaria de quien mira), calculada sobre la hora simulada
const localFmt = new Intl.DateTimeFormat('es-CL', { year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23', timeZoneName: 'short' });
const localTime = (d) => {
  const p = Object.fromEntries(localFmt.formatToParts(d).map((x) => [x.type, x.value]));
  return `<span class="ld">${p.year}-${p.month}-${p.day} </span>${p.hour}:${p.minute}:${p.second} ${p.timeZoneName}`;
};
let hudTimer = 0;
const smoothstep = (a, b, x) => { const t = THREE.MathUtils.clamp((x - a) / (b - a), 0, 1); return t * t * (3 - 2 * t); };

let last = performance.now();
function frame(now) {
  const dt = Math.min((now - last) / 1000, 0.1);
  last = now;
  simMs += dt * 1000 * speed;
  const date = new Date(simMs);

  // órbita y Sol
  const st = orbit.state(date);
  issPos.set(...eciToScene(...st.pos)).multiplyScalar(0.001);          // unidades de 1000 km
  _v.set(...eciToScene(...st.vel)).normalize();
  sunDir.set(...eciToScene(...sunDirectionECI(date))).normalize();

  F.up.copy(issPos).normalize();
  F.fwd.copy(_v).addScaledVector(F.up, -_v.dot(F.up)).normalize();
  F.h.crossVectors(F.up, F.fwd);

  // origen flotante: la ISS en (0,0,0), la Tierra se mueve
  const center = issPos.clone().negate();
  earth.update({ sunDir, center, gmstAngle: gmst(date), cloudDrift: ((simMs / 1000) * 2.2e-6) % (Math.PI * 2) });

  // orientación de la ISS: eje X del modelo = cenit, Y = dirección de vuelo, Z = normal orbital (armadura)
  _m.makeBasis(F.up, F.fwd, F.h);
  issRoot.quaternion.setFromRotationMatrix(_m);
  const inCupola = viewName === 'cupola';
  if (inCupola) { issRoot.updateMatrixWorld(true); cupola.rig.getWorldPosition(cupolaWorld); cupola.updateClip(true); }

  // eclipse: la ISS entra en la sombra de la Tierra
  const along = issPos.dot(sunDir);
  const perp = Math.sqrt(Math.max(issPos.lengthSq() - along * along, 0));
  const lit = along > 0 ? 1 : smoothstep(EARTH_R * 0.990, EARTH_R * 1.012, perp);
  // dentro de la Cúpula la sombra se centra en ella (mapa de ±6 m); afuera, en toda la ISS
  if (inCupola) sunLight.target.position.copy(cupolaWorld); else sunLight.target.position.set(0, 0, 0);
  sunLight.position.copy(sunDir).multiplyScalar(0.0001).add(sunLight.target.position);
  sunLight.intensity = SUN_E * lit;
  const dayBelow = smoothstep(-0.25, 0.6, F.up.dot(sunDir));
  earthshine.position.copy(F.up).multiplyScalar(-0.0001);
  earthshine.intensity = 0.04 * SUN_E * dayBelow;
  scene.environmentIntensity = 0.55 * dayBelow + 0.015;      // la Tierra iluminada ilumina y se refleja en la estación
  scene.environmentRotation.setFromQuaternion(issRoot.quaternion);

  // cámara
  const k = 1 - Math.exp(-dt * 10);
  const view = VIEWS[viewName];
  if (view.kind === 'orbit') {
    cam.az += (cam.azT - cam.az) * k; cam.el += (cam.elT - cam.el) * k;
    cam.dist = Math.exp(Math.log(cam.dist) + (Math.log(cam.distT) - Math.log(cam.dist)) * k);
    const fr = view.frame === 'lvlh' ? F : WORLD_FRAME;
    const target = view.target === 'earth' ? center : _v.set(0, 0, 0);
    const ce = Math.cos(cam.el);
    camera.position.copy(target)
      .addScaledVector(fr.up, Math.sin(cam.el) * cam.dist)
      .addScaledVector(fr.fwd, ce * Math.cos(cam.az) * cam.dist)
      .addScaledVector(fr.h, ce * Math.sin(cam.az) * cam.dist);
    camera.up.copy(fr.up);
    camera.lookAt(target);
  } else {
    // dentro de la Cúpula: mirar con yaw/pitch (0 = sentido de vuelo) y flotar con inercia, sin atravesar las paredes
    cam.yaw += (cam.yawT - cam.yaw) * k; cam.pitch += (cam.pitchT - cam.pitch) * k;
    _q2.setFromEuler(_eul.set(cam.pitch, cam.yaw - Math.PI / 2, 0, 'YXZ'));   // marco del rig: mira a +X con yaw = 0
    const fwdL = _fv.set(0, 0, -1).applyQuaternion(_q2), rightL = _rv.set(1, 0, 0).applyQuaternion(_q2);
    const has = (...c) => c.some((x) => keys.has(x));
    const mf = (has('KeyW', 'ArrowUp') ? 1 : 0) - (has('KeyS', 'ArrowDown') ? 1 : 0);
    const mr = (has('KeyD', 'ArrowRight') ? 1 : 0) - (has('KeyA', 'ArrowLeft') ? 1 : 0);
    const mu = (has('Space', 'KeyE') ? 1 : 0) - (has('KeyC', 'KeyQ') ? 1 : 0);
    cam.vel.addScaledVector(fwdL, mf * dt * 1.6).addScaledVector(rightL, mr * dt * 1.6).y += mu * dt * 1.6;
    cam.vel.multiplyScalar(Math.exp(-dt * 2.2)).clampLength(0, 0.9);
    cam.pos.addScaledVector(cam.vel, dt);
    cam.pos.y = THREE.MathUtils.clamp(cam.pos.y, Y_MIN, Y_MAX);
    const rMax = maxRadiusAt(cam.pos.y), r = Math.hypot(cam.pos.x, cam.pos.z);
    if (r > rMax) { cam.pos.x *= rMax / r; cam.pos.z *= rMax / r; cam.vel.multiplyScalar(0.5); }
    camera.position.copy(cam.pos).applyMatrix4(cupola.rig.matrixWorld);
    cupola.rig.getWorldQuaternion(_q);
    camera.quaternion.copy(_q).multiply(_q2);
  }

  sun.update(camera.position, sunDir);

  // destellos: se atenúan si el Sol está tapado por la Tierra
  const toEarth = _v.copy(center).sub(camera.position);
  const dEarth = toEarth.length();
  const angRad = Math.asin(Math.min(EARTH_R / dEarth, 1));
  const sep = Math.acos(THREE.MathUtils.clamp(toEarth.normalize().dot(sunDir), -1, 1));
  const unblocked = dEarth < EARTH_R ? 0 : smoothstep(angRad - 0.0005, angRad + 0.012, sep);
  const sunPt = camera.position.clone().addScaledVector(sunDir, 1500);
  const ndc = sunPt.clone().project(camera);
  const front = camera.getWorldDirection(new THREE.Vector3()).dot(sunDir) > 0.02;
  // Dentro de la Cúpula no hay destello de lente: sus "fantasmas" son una capa 2D que no sabe de la estación y se dibujaba encima de
  // paneles y vigas (parecían luces fijas que atraviesan la estructura). El Sol y su halo siguen en 3D, ocluidos por el z-buffer.
  flare.update(ndc, !inCupola && front && Math.abs(ndc.x) < 1.6 && Math.abs(ndc.y) < 1.6 ? unblocked : 0, camera.aspect);

  earth.setPatch(gibs.texture, gibs.box, gibs.fade);

  if (frameNo++ % 3 === 0) renderer.shadowMap.needsUpdate = true;
  composer.render(dt);
  renderer.autoClear = false;
  renderer.render(flare.scene, flare.cam);
  renderer.autoClear = true;

  // marcador de la ISS en vistas lejanas
  const far = (view.kind === 'orbit') && cam.dist > 0.03;
  if (far && issReady) {
    const p = new THREE.Vector3(0, 0, 0).project(camera);
    marker.hidden = p.z > 1 || p.z < -1;
    marker.style.transform = `translate(${(p.x * 0.5 + 0.5) * innerWidth}px, ${(-p.y * 0.5 + 0.5) * innerHeight}px)`;
  } else marker.hidden = true;

  // telemetría (10 Hz)
  hudTimer += dt;
  if (hudTimer > 0.1) {
    hudTimer = 0;
    const g = orbit.geodetic(date, st.pos);
    const aheadState = orbit.state(new Date(simMs + 45000));
    const ahead = orbit.geodetic(new Date(simMs + 45000), aheadState.pos);
    gibs.update({ lat: g.lat, lon: g.lon, ahead, simMs, speed, dt: 0.1 });
    tel.img.textContent = gibs.fade > 0.5 ? gibs.label : (gibs.busy ? 'Cargando…' : 'Mapa base 8K');
    const speedKmS = Math.hypot(...st.vel);
    tel.lat.textContent = `${Math.abs(g.lat).toFixed(3)}° ${g.lat >= 0 ? 'N' : 'S'}`;
    tel.lon.textContent = `${Math.abs(g.lon).toFixed(3)}° ${g.lon >= 0 ? 'E' : 'O'}`;
    tel.alt.textContent = `${g.alt.toFixed(1)} km`;
    tel.vel.textContent = `${speedKmS.toFixed(2)} km/s · ${Math.round(speedKmS * 3600).toLocaleString('es-CL')} km/h`;
    tel.sun.textContent = lit > 0.99 ? 'Iluminada' : lit < 0.01 ? 'Sombra de la Tierra' : (along > 0 ? '…' : 'Amanecer/atardecer orbital');
    tel.src.textContent = orbit.source;
    tel.utc.textContent = `${date.toISOString().slice(0, 19).replace('T', ' ')} UTC${speed !== 1 ? ` · ×${speed}` : ''}`;
    tel.local.innerHTML = `Hora local · ${localTime(date)}`;   // solo contiene números y la abreviatura de zona del propio navegador
  }
}

// ───────────── arranque ─────────────
addEventListener('resize', () => {
  camera.aspect = innerWidth / innerHeight;
  camera.updateProjectionMatrix();
  renderer.setSize(innerWidth, innerHeight, false);
  composer.setSize(innerWidth, innerHeight);
  stars.setViewport(renderer.getPixelRatio(), innerHeight);
});

let started = false;
const start = () => {
  if (started) return;
  started = true;
  setView(params.get('cam') in VIEWS ? params.get('cam') : 'iss', true);
  renderer.setAnimationLoop(frame);
  const loader = document.getElementById('loader');
  loader.classList.add('done');
  setTimeout(() => loader.remove(), 1200);
  window.__sim = { setView, setSpeed, scene, camera, renderer, earth, cam, cupola, keys, get simMs() { return simMs; } };
};
// esperar el TLE solo un momento: si la red tarda, se arranca con la órbita aproximada y se actualiza al llegar
const tleOrTimeout = () => Promise.race([tleReady, new Promise((r) => setTimeout(r, 3500))]);
manager.onLoad = () => { tleOrTimeout().finally(start); };
setTimeout(start, 15000);
