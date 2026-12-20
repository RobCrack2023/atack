// Interior de la Cúpula de la ISS (módulo de observación): 6 ventanas trapezoidales + 1 central redonda de 80 cm.
// Se construye de forma procedural, en METROS, dentro de un "rig" a escala 1e-6 (1 unidad de escena = 1000 km).
// Marco local del rig: +Y = cenit (hacia el nodo), -Y = nadir (hacia la Tierra), +X = sentido de vuelo.
import * as THREE from 'three';

export const CUP = {
  yHatch: 0,        // plano de la escotilla, donde la Cúpula se une al nodo
  hatchR: 0.62,     // radio del pasaje hacia el nodo
  tubeTop: 1.3,     // largo del pasaje que se ve hacia arriba
  yA: -0.42,        // anillo superior de las ventanas
  yB: -1.82,        // anillo inferior (rodea la ventana central)
  RA: 1.45,         // radio (a los vértices) del hexágono superior
  RB: 0.78,         // radio (a los vértices) del hexágono inferior
  winR: 0.40,       // ventana central: 80 cm de diámetro
};

const V3 = THREE.Vector3;
const D = Math.PI / 3;
// mismas esquinas que CylinderGeometry con 6 segmentos: x = R·sin, z = R·cos
const corner = (R, y, i) => new V3(R * Math.sin(i * D), y, R * Math.cos(i * D));

/** radio máximo (m) al que puede flotar la cámara a la altura y, para no atravesar las paredes */
export function maxRadiusAt(y) {
  const t0 = (y - CUP.yA) / (CUP.yHatch - CUP.yA);        // 1 en la escotilla, 0 en el anillo superior de ventanas
  let wall;
  if (y >= CUP.yHatch) wall = CUP.hatchR;
  else if (y >= CUP.yA) wall = 0.74 + (CUP.RA * 0.866 - 0.74) * (1 - t0);
  else {
    const t = Math.min(1, (CUP.yA - y) / (CUP.yA - CUP.yB));
    wall = (CUP.RA + (CUP.RB - CUP.RA) * t) * 0.866;       // apotema del hexágono
  }
  return Math.max(0.12, wall - 0.22);
}
export const Y_MIN = CUP.yB + 0.30;
export const Y_MAX = CUP.tubeTop - 0.25;

// ───────────── texturas procedurales ─────────────
function canvasTex(w, h, draw, srgb = true) {
  const c = document.createElement('canvas');
  c.width = w; c.height = h;
  draw(c.getContext('2d'), w, h);
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = srgb ? THREE.SRGBColorSpace : THREE.NoColorSpace;
  t.anisotropy = 8;
  t.wrapS = t.wrapT = THREE.RepeatWrapping;
  return t;
}

// panel de aluminio claro con juntas, tornillos y algo de ruido
function panelTexture() {
  return canvasTex(512, 512, (g, w, h) => {
    g.fillStyle = '#9a9ea5'; g.fillRect(0, 0, w, h);
    for (let i = 0; i < 9000; i++) {
      const v = 140 + Math.random() * 30;
      g.fillStyle = `rgba(${v},${v},${v + 4},0.35)`;
      g.fillRect(Math.random() * w, Math.random() * h, 1.5, 1.5);
    }
    g.strokeStyle = 'rgba(40,44,52,0.55)'; g.lineWidth = 3;
    g.strokeRect(2, 2, w - 4, h - 4);
    g.strokeStyle = 'rgba(40,44,52,0.25)'; g.lineWidth = 1.5;
    g.beginPath(); g.moveTo(w / 2, 0); g.lineTo(w / 2, h); g.moveTo(0, h / 2); g.lineTo(w, h / 2); g.stroke();
    g.fillStyle = 'rgba(60,64,72,0.7)';
    for (const [x, y] of [[18, 18], [w - 18, 18], [18, h - 18], [w - 18, h - 18], [w / 2, 18], [w / 2, h - 18]]) {
      g.beginPath(); g.arc(x, y, 4, 0, 7); g.fill();
    }
  });
}

// pantalla de la estación de trabajo robótica
function screenTexture(kind) {
  return canvasTex(256, 160, (g, w, h) => {
    g.fillStyle = '#031208'; g.fillRect(0, 0, w, h);
    g.strokeStyle = '#27d46a'; g.fillStyle = '#27d46a'; g.lineWidth = 1.5;
    g.font = '11px monospace';
    g.strokeRect(4, 4, w - 8, h - 8);
    if (kind === 0) {
      g.fillText('CUPOLA  RWS  ·  CANADARM2', 12, 22);
      ['JNT SH-ROLL  +012.4', 'JNT SH-YAW   -047.8', 'JNT SH-PITCH +021.0', 'JNT EL-PITCH -088.3', 'JNT WR-PITCH +005.9', 'JNT WR-YAW   +000.0'].forEach((s, i) => g.fillText(s, 12, 46 + i * 15));
      g.fillText('MODE  AUTO   RATE  COARSE', 12, 146);
    } else if (kind === 1) {
      g.fillText('CAMARA  EXT  ·  P1-TRUSS', 12, 22);
      g.beginPath(); g.arc(w / 2, 88, 46, 0, 7); g.stroke();
      g.beginPath(); g.moveTo(w / 2 - 60, 88); g.lineTo(w / 2 + 60, 88); g.moveTo(w / 2, 40); g.lineTo(w / 2, 136); g.stroke();
      g.fillText('REC', w - 40, 22);
    } else {
      g.fillText('TELEMETRIA  ·  ORBITA', 12, 22);
      g.beginPath(); g.moveTo(12, 120);
      for (let x = 12; x < w - 12; x += 4) g.lineTo(x, 88 + Math.sin(x * 0.07) * 28);
      g.stroke();
      g.fillText('ALT  ~420 km', 12, 146);
    }
  });
}

function box(w, h, d, mat) { return new THREE.Mesh(new THREE.BoxGeometry(w, h, d), mat); }

/** viga entre a y b, de ancho w y espesor t; "hint" indica hacia dónde mira su espesor (hacia el interior) */
function beam(a, b, w, t, hint, mat) {
  const y = b.clone().sub(a); const len = y.length(); y.normalize();
  const z = hint.clone().addScaledVector(y, -hint.dot(y)).normalize();
  const x = new V3().crossVectors(y, z);
  const m = box(w, len, t, mat);
  m.position.copy(a).add(b).multiplyScalar(0.5);
  m.quaternion.setFromRotationMatrix(new THREE.Matrix4().makeBasis(x, y, z));
  return m;
}

/** placa hexagonal con un agujero circular, en el plano y (el grosor crece hacia abajo) */
function hexPlate(outerR, holeR, thick, y, mat) {
  const s = new THREE.Shape();
  for (let i = 0; i <= 6; i++) {
    const x = outerR * Math.sin(i * D), yy = outerR * Math.cos(i * D);
    if (i === 0) s.moveTo(x, yy); else s.lineTo(x, yy);
  }
  const hole = new THREE.Path(); hole.absarc(0, 0, holeR, 0, Math.PI * 2, true);
  s.holes.push(hole);
  const g = new THREE.ExtrudeGeometry(s, { depth: thick, bevelEnabled: false, curveSegments: 48 });
  g.rotateX(Math.PI / 2);                     // (x, y, z) -> (x, -z, y): el grosor va hacia -Y y las esquinas coinciden con las del cilindro
  const m = new THREE.Mesh(g, mat);
  m.position.y = y;
  return m;
}

export function createCupola() {
  const rig = new THREE.Group();
  rig.name = 'cupolaRig';
  rig.scale.setScalar(1e-6);                  // 1 m = 1e-6 unidades de escena
  rig.visible = false;
  const inner = new THREE.Group();
  rig.add(inner);

  // ── materiales ──
  const panelTex = panelTexture();
  const matPanel = new THREE.MeshStandardMaterial({ map: panelTex, roughness: 0.7, metalness: 0.25, side: THREE.DoubleSide });
  const panelCeil = panelTex.clone(); panelCeil.repeat.set(12, 1); panelCeil.needsUpdate = true;
  const matCeil = new THREE.MeshStandardMaterial({ map: panelCeil, roughness: 0.7, metalness: 0.25, side: THREE.DoubleSide });
  const panelTube = panelTex.clone(); panelTube.repeat.set(8, 3); panelTube.needsUpdate = true;
  const matTube = new THREE.MeshStandardMaterial({ map: panelTube, roughness: 0.75, metalness: 0.2, side: THREE.DoubleSide });
  const matFrame = new THREE.MeshStandardMaterial({ color: 0x3b4047, roughness: 0.55, metalness: 0.55 });
  const matDark = new THREE.MeshStandardMaterial({ color: 0x1b1e24, roughness: 0.8, metalness: 0.2 });
  const matRail = new THREE.MeshStandardMaterial({ color: 0xd6a416, roughness: 0.4, metalness: 0.55 });
  const matGlass = new THREE.MeshStandardMaterial({
    // rugosidad alta: con un cristal casi espejo (0.04) las 3 luces interiores dejaban reflejos puntuales muy intensos, visibles
    // siempre como "luces" blancas y azules flotando en el cielo y sobre los paneles
    color: 0xcfe6ff, roughness: 0.65, metalness: 0, transparent: true, opacity: 0.07,
    depthWrite: false, side: THREE.DoubleSide, envMapIntensity: 1.6,
  });
  const matLed = new THREE.MeshBasicMaterial({ color: 0xfff0d2 });
  const shade = (m, cast = true) => { m.castShadow = cast; m.receiveShadow = true; inner.add(m); return m; };

  const { yHatch, hatchR, tubeTop, yA, yB, RA, RB, winR } = CUP;

  // ── pasaje hacia el nodo (hacia arriba) y su fondo ──
  const tube = new THREE.Mesh(new THREE.CylinderGeometry(hatchR, hatchR, tubeTop, 28, 1, true), matTube);
  tube.position.y = tubeTop / 2;
  shade(tube, true);                                   // el pasaje y su fondo proyectan sombra: el Sol no se cuela por el nodo
  const cap = new THREE.Mesh(new THREE.CircleGeometry(hatchR, 28), matPanel);
  cap.rotation.x = Math.PI / 2; cap.position.y = tubeTop;
  shade(cap, true);
  for (const [x, z] of [[0.28, 0.2], [-0.3, -0.18], [0.05, -0.38]]) {          // racks al fondo del nodo
    const r = box(0.26, 0.05, 0.18, matDark); r.position.set(x, tubeTop - 0.03, z); shade(r, false);
  }
  for (const sx of [-1, 1]) {                                                    // pasamanos dentro del pasaje
    const r = new THREE.Mesh(new THREE.CylinderGeometry(0.013, 0.013, 0.9, 10), matRail);
    r.position.set(sx * (hatchR - 0.05), 0.65, 0); shade(r, false);
  }

  // ── placa superior y techo (tronco hexagonal) ──
  shade(hexPlate(0.78, hatchR, 0.025, yHatch, matFrame), false);
  const ceilH = yHatch - yA - 0.03;
  const ceil = new THREE.Mesh(new THREE.CylinderGeometry(0.76, RA, ceilH, 6, 1, true), matCeil);
  ceil.position.y = yHatch - 0.025 - ceilH / 2;
  shade(ceil, true);

  // ── marco de las ventanas: 6 montantes + 6 travesaños superiores + placa de la ventana central ──
  const A = (i) => corner(RA, yA, i);
  const B = (i) => corner(RB, yB, i);
  for (let i = 0; i < 6; i++) {
    const radial = new V3(Math.sin(i * D), 0, Math.cos(i * D));
    shade(beam(A(i), B(i), 0.12, 0.09, radial.clone().negate(), matFrame));      // montante entre dos ventanas
    // travesaño superior: su espesor mira al interior del panel
    const n = new V3().crossVectors(A(i + 1).sub(A(i)), B(i).sub(A(i))).normalize();
    const mid = A(i).add(A(i + 1)).multiplyScalar(0.5);
    if (n.dot(mid) > 0) n.negate();                                               // que apunte al eje
    shade(beam(A(i), A(i + 1), 0.12, 0.1, n, matFrame));
  }
  shade(hexPlate(RB + 0.07, winR, 0.07, yB + 0.01, matFrame), true);
  const bezel = new THREE.Mesh(new THREE.TorusGeometry(winR + 0.012, 0.014, 8, 56), matDark);
  bezel.rotation.x = Math.PI / 2; bezel.position.y = yB - 0.005;
  shade(bezel, false);

  // ── vidrios (muy tenues): dan el reflejo sutil sin tapar la vista ──
  for (let i = 0; i < 6; i++) {
    const g = new THREE.BufferGeometry();
    const p = [A(i), A(i + 1), B(i + 1), B(i)];
    g.setAttribute('position', new THREE.Float32BufferAttribute(p.flatMap((v) => v.toArray()), 3));
    g.setIndex([0, 1, 2, 0, 2, 3]);
    g.computeVertexNormals();
    const m = new THREE.Mesh(g, matGlass); m.renderOrder = 2; inner.add(m);
  }
  const glassC = new THREE.Mesh(new THREE.CircleGeometry(winR, 56), matGlass);
  glassC.rotation.x = -Math.PI / 2; glassC.position.y = yB - 0.02; glassC.renderOrder = 2;
  inner.add(glassC);

  // ── pasamanos en el techo, uno por cara ──
  const railGeo = new THREE.CylinderGeometry(0.012, 0.012, 0.5, 10);
  const postGeo = new THREE.CylinderGeometry(0.009, 0.009, 0.07, 8);
  for (let k = 0; k < 6; k++) {
    const phi = (30 + 60 * k) * Math.PI / 180;
    const u = new V3(Math.sin(phi), 0, Math.cos(phi));
    const tg = new V3(-u.z, 0, u.x);
    const sl = u.clone().multiplyScalar(0.866 * (RA - 0.76)).setY(-(yHatch - yA));      // pendiente hacia abajo y afuera
    const n = new V3().crossVectors(tg, sl).normalize(); if (n.y > 0) n.negate();
    const c = u.clone().multiplyScalar(0.866 * (0.76 + RA) / 2).setY(yHatch - 0.025 - (yHatch - yA) / 2).addScaledVector(n, 0.06);
    const rail = new THREE.Mesh(railGeo, matRail);
    rail.position.copy(c); rail.quaternion.setFromUnitVectors(new V3(0, 1, 0), tg); shade(rail, false);
    for (const s of [-0.2, 0.2]) {
      const post = new THREE.Mesh(postGeo, matFrame);
      post.position.copy(c).addScaledVector(tg, s).addScaledVector(n, -0.03);
      post.quaternion.setFromUnitVectors(new V3(0, 1, 0), n); shade(post, false);
    }
  }

  // ── estación de trabajo robótica (lado de popa) ──
  const rws = new THREE.Group(); rws.position.set(-0.86, -0.36, 0); inner.add(rws);
  const base = box(0.34, 0.16, 0.74, matDark); base.castShadow = base.receiveShadow = true; rws.add(base);
  [0, 1, 2].forEach((i) => {
    const mat = new THREE.MeshStandardMaterial({
      color: 0x000000, emissive: 0xffffff, emissiveMap: screenTexture(i), emissiveIntensity: 1.3, roughness: 0.4,
    });
    const scr = new THREE.Mesh(new THREE.PlaneGeometry(0.22, 0.14), mat);
    scr.position.set(0.1, 0.13, (i - 1) * 0.24);
    scr.rotation.set(0, Math.PI / 2, 0);
    scr.rotateOnWorldAxis(new V3(0, 0, 1), -0.45);
    rws.add(scr);
  });
  for (const z of [-0.27, 0.27]) {                                                     // controladores manuales
    const pod = box(0.1, 0.05, 0.1, matFrame); pod.position.set(0.2, -0.02, z); rws.add(pod);
    const stick = new THREE.Mesh(new THREE.CylinderGeometry(0.014, 0.02, 0.1, 12), matDark);
    stick.position.set(0.2, 0.05, z); rws.add(stick);
  }

  // ── tira de luz LED alrededor de la escotilla ──
  const led = new THREE.Mesh(new THREE.TorusGeometry(0.69, 0.009, 6, 56), matLed);
  led.rotation.x = Math.PI / 2; led.position.y = yHatch - 0.04;
  inner.add(led);

  // ── luces interiores (intensidad 0 si no se está dentro, para no recompilar shaders al entrar y salir) ──
  // La atenuación de three tiene un piso (1/max(d²,0.01)) que a esta escala vale 100 fijo dentro del alcance: la intensidad es directa.
  const mk = (color, I, pos) => {
    const l = new THREE.PointLight(color, 0, 4.2e-6, 2);
    l.position.set(...pos); l.userData.I = I; rig.add(l); return l;
  };
  const lights = [
    mk(0xfff1dc, 0.030, [0, -0.2, 0]),
    mk(0xaed6ff, 0.016, [-0.55, -0.25, 0]),
    mk(0xfff1dc, 0.014, [0, 0.7, 0]),
  ];

  // ── recorte del modelo exterior ──
  // Algunas mallas del modelo (sobre todo «Airlock.001», que mezcla media estación) traen restos que se meten en el volumen de la
  // Cúpula y taparían el interior. Mientras se está dentro se recorta todo lo que caiga en un "barril" hexagonal (techo + ventanas)
  // algo más grande que el interior. Son 14 planos con clipIntersection: solo se recorta lo que queda dentro de TODOS.
  const GROW = 1.3;
  const AA = (i) => corner(RA * GROW, yA, i);
  const BB = (i) => corner(RB * GROW, yB - 0.12, i);
  const outward = (p0, p1, p2) => {                          // plano por 3 puntos, con la normal hacia afuera del barril
    const n = new V3().crossVectors(p1.clone().sub(p0), p2.clone().sub(p0)).normalize();
    const c = p0.clone().add(p1).add(p2).multiplyScalar(1 / 3);
    if (n.dot(c.clone().sub(new V3(0, -0.9, 0))) < 0) n.negate();
    return new THREE.Plane().setFromNormalAndCoplanarPoint(n, p0);
  };
  // Por encima de las ventanas el volumen sigue recto hacia arriba (prisma hexagonal) hasta pasar el fondo del pasaje: los restos del
  // casco del nodo que invaden ese hueco se ven desde dentro, así que hay que recortarlos también. Sigue siendo convexo.
  const yTopClip = tubeTop + 0.25;
  const clipLocal = [new THREE.Plane().setFromNormalAndCoplanarPoint(new V3(0, 1, 0), new V3(0, yTopClip, 0)),
    new THREE.Plane().setFromNormalAndCoplanarPoint(new V3(0, -1, 0), new V3(0, yB - 0.12, 0))];
  for (let i = 0; i < 6; i++) {
    clipLocal.push(outward(AA(i), AA(i + 1), BB(i)));                                   // cara inferior (ventanas)
    const up = AA(i).clone().setY(yTopClip);
    clipLocal.push(outward(AA(i), AA(i + 1), up));                                      // cara vertical (techo y pasaje)
  }
  const clipPlanes = clipLocal.map(() => new THREE.Plane(new V3(0, 1, 0), 1e9));
  /** actualiza los planos al marco del mundo; apagado = todos "lejos", así no se recorta nada */
  const updateClip = (on) => {
    clipPlanes.forEach((p, i) => {
      if (on) p.copy(clipLocal[i]).applyMatrix4(rig.matrixWorld);
      else { p.normal.set(0, 1, 0); p.constant = 1e9; }
    });
  };

  const setActive = (on) => {
    rig.visible = on;
    lights.forEach((l) => { l.intensity = on ? l.userData.I : 0; });
    updateClip(false);
  };

  return { rig, setActive, lights, clipPlanes, updateClip };
}
