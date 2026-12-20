// Optimiza el GLB «ISS (D) IGOAL» de NASA 3D Resources para la web (96 MB → ~14 MB).
//   npm i @gltf-transform/core @gltf-transform/extensions @gltf-transform/functions draco3dgltf meshoptimizer sharp
//   node optimize-iss.mjs <entrada.glb> <salida.glb> 0.3 1024 0.004
// Hace: materiales opacos (el alfa del PNG es «smoothness» de Unity), texturas a WebP con tope según importancia,
// UV basura anuladas (el original trae vértices con UV = -1382), aplanar/unir por material, cuantizar posición y normal, Draco.
// Nota: la simplificación de malla apenas reduce (las costuras de atributos la bloquean); el modelo final conserva ~2 M de triángulos.
import { NodeIO } from '@gltf-transform/core';
import { ALL_EXTENSIONS, KHRDracoMeshCompression } from '@gltf-transform/extensions';
import { prune, flatten, join, weld, simplify, dedup, quantize } from '@gltf-transform/functions';
import draco3d from 'draco3dgltf';
import { MeshoptSimplifier } from 'meshoptimizer';
import sharp from 'sharp';
const [,, inFile, outFile, ratioArg = '0.3', maxTex = '1024'] = process.argv;
const io = new NodeIO().registerExtensions(ALL_EXTENSIONS).registerDependencies({
  'draco3d.decoder': await draco3d.createDecoderModule(),
  'draco3d.encoder': await draco3d.createEncoderModule(),
});
const doc = await io.read(inFile);
const root = doc.getRoot();
const log = (s) => console.log(`[${Math.round(process.memoryUsage().rss/1048576)} MB] ${s}`);
const triCount = () => { let t=0; for (const m of root.listMeshes()) for (const p of m.listPrimitives()) t += (p.getIndices()?.getCount() ?? p.getAttribute('POSITION').getCount())/3; return Math.round(t/1000)+'k'; };

// 1. materiales: opacos, sin KHR_materials_* raros, rugosidad/metal razonables
for (const m of root.listMaterials()) {
  m.setAlphaMode('OPAQUE');
  m.setDoubleSided(false);
}
log('materiales ok, tris ' + triCount());

// 2. texturas: base sin alfa, WebP; resolución según importancia (memoria de GPU)
const MAIN = /^(Truss|IROSA|ELC_Base|Zvezda|MLM|USLab|Columbus$|JEM_PM|Airlock|Node 1|Node 2_3|Zarya|Node\.Cupola|BEAM)/;
const texInfo = new Map(); // textura -> { main, base }
for (const m of root.listMaterials()) {
  const main = MAIN.test(m.getName());
  for (const [slot, t] of [['base', m.getBaseColorTexture()], ['mr', m.getMetallicRoughnessTexture()], ['normal', m.getNormalTexture()], ['occ', m.getOcclusionTexture()], ['em', m.getEmissiveTexture()]]) {
    if (!t) continue;
    const prev = texInfo.get(t);
    texInfo.set(t, { main: main || prev?.main, base: slot === 'base' || prev?.base });
  }
}
const LIMITS = { baseMain: +maxTex, baseSmall: +maxTex / 2, otherMain: +maxTex / 2, otherSmall: +maxTex / 4 };
let before = 0, after = 0;
for (const t of root.listTextures()) {
  const info = texInfo.get(t);
  if (!info) continue;                       // huérfana (duplicado PNG): prune la quita
  const img = t.getImage(); before += img.byteLength;
  const lim = info.base ? (info.main ? LIMITS.baseMain : LIMITS.baseSmall) : (info.main ? LIMITS.otherMain : LIMITS.otherSmall);
  let s = sharp(Buffer.from(img));
  const meta = await s.metadata();
  const side = Math.min(lim, Math.max(meta.width, meta.height));
  s = s.resize(side, side, { fit: 'fill', kernel: 'lanczos3' });
  if (info.base) s = s.removeAlpha();
  const out = await s.webp({ quality: info.base ? 84 : 88, effort: 4 }).toBuffer();
  t.setImage(new Uint8Array(out)).setMimeType('image/webp');
  after += out.byteLength;
}
log(`texturas ${(before/1048576).toFixed(1)} MB -> ${(after/1048576).toFixed(1)} MB (${texInfo.size} usadas)`);
await doc.transform(prune());

// 3. geometría: aplanar, unir por material, soldar, simplificar
await doc.transform(flatten());
await doc.transform(dedup());
await doc.transform(join({ keepMeshes: false, keepNamed: false }));
log('joined, tris ' + triCount() + ', prims ' + root.listMeshes().reduce((a,m)=>a+m.listPrimitives().length,0));
// UV basura (hay vértices con UV = -1382): arruinan cualquier cuantización; se anulan
let badUV = 0;
for (const m of root.listMeshes()) for (const p of m.listPrimitives()) {
  const uv = p.getAttribute('TEXCOORD_0'); if (!uv) continue;
  const a = uv.getArray();
  for (let i = 0; i < a.length; i += 2) if (Math.abs(a[i]) > 16 || Math.abs(a[i + 1]) > 16) { a[i] = a[i + 1] = 0; badUV++; }
  uv.setArray(a);
}
log('UV basura anuladas: ' + badUV);
await doc.transform(weld({ tolerance: 0.0001 }));
log('weld, tris ' + triCount());
await MeshoptSimplifier.ready;
await doc.transform(simplify({ simplifier: MeshoptSimplifier, ratio: +ratioArg, error: +(process.argv[6] ?? 0.003), lockBorder: false }));
log('simplify, tris ' + triCount());
await doc.transform(prune());
await doc.transform(quantize({ pattern: /^(POSITION|NORMAL)$/, quantizePosition: 16, quantizeNormal: 8 }));
log('quantize ok');

// 4. Draco
doc.createExtension(KHRDracoMeshCompression).setRequired(true).setEncoderOptions({ method: KHRDracoMeshCompression.EncoderMethod.EDGEBREAKER, encodeSpeed: 5, decodeSpeed: 5, quantizePosition: 14, quantizeNormal: 9, quantizeTexcoord: 14 });
await io.write(outFile, doc);
import fs from 'fs';
log(`escrito ${outFile}: ${(fs.statSync(outFile).size/1048576).toFixed(2)} MB`);
