// Servidor estático de la Estación Espacial para tu PC. Sin dependencias: solo necesita Node 18+.
// nginx del VPS (atack.iot-robotics.cl) reenvía aquí por el túnel WireGuard, igual que con IslaKraft.
//   node servir.mjs                      → escucha en 10.10.0.2:8091 y sirve la carpeta ./dist
//   HOST=0.0.0.0 PORT=8091 node servir.mjs
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), process.env.ROOT || 'dist');
const HOST = process.env.HOST || '10.10.0.2';   // solo el túnel; el juego sigue en su puerto
const PORT = +(process.env.PORT || 8091);

const MIME = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8',
  '.json': 'application/json', '.svg': 'image/svg+xml', '.png': 'image/png', '.jpg': 'image/jpeg', '.webp': 'image/webp',
  '.glb': 'model/gltf-binary', '.wasm': 'application/wasm', '.txt': 'text/plain; charset=utf-8',
};
const COMPRESSIBLE = new Set(['.html', '.js', '.css', '.json', '.svg', '.wasm', '.txt']);
const cache = new Map();   // ruta -> { mtime, gz }

const server = http.createServer((req, res) => {
  try {
    const url = new URL(req.url, 'http://x');
    let rel = decodeURIComponent(url.pathname);
    if (rel.endsWith('/')) rel += 'index.html';
    let file = path.join(ROOT, rel);
    if (!file.startsWith(ROOT + path.sep) && file !== ROOT) { res.writeHead(403).end('prohibido'); return; }
    if (!fs.existsSync(file) || fs.statSync(file).isDirectory()) file = path.join(ROOT, 'index.html');
    const ext = path.extname(file).toLowerCase();
    const st = fs.statSync(file);
    const headers = {
      'Content-Type': MIME[ext] || 'application/octet-stream',
      'Cache-Control': ext === '.html' ? 'no-cache' : 'public, max-age=604800',
      'X-Content-Type-Options': 'nosniff',
      'Last-Modified': st.mtime.toUTCString(),
    };
    if (req.headers['if-modified-since'] && new Date(req.headers['if-modified-since']) >= new Date(Math.floor(st.mtimeMs / 1000) * 1000)) {
      res.writeHead(304, headers).end(); return;
    }
    const wantsGzip = COMPRESSIBLE.has(ext) && /\bgzip\b/.test(req.headers['accept-encoding'] || '');
    if (wantsGzip) {
      let c = cache.get(file);
      if (!c || c.mtime !== st.mtimeMs) { c = { mtime: st.mtimeMs, gz: zlib.gzipSync(fs.readFileSync(file), { level: 6 }) }; cache.set(file, c); }
      res.writeHead(200, { ...headers, 'Content-Encoding': 'gzip', 'Content-Length': c.gz.length, Vary: 'Accept-Encoding' });
      res.end(req.method === 'HEAD' ? undefined : c.gz);
      return;
    }
    res.writeHead(200, { ...headers, 'Content-Length': st.size });
    if (req.method === 'HEAD') res.end(); else fs.createReadStream(file).pipe(res);
  } catch (e) {
    res.writeHead(500).end('error');
    console.error(e);
  }
});

server.on('error', (e) => {
  if (e.code === 'EADDRNOTAVAIL') console.error(`\nNo encuentro la dirección ${HOST} en este equipo. ¿Está activo el túnel WireGuard? Prueba: set HOST=0.0.0.0 && node servir.mjs`);
  else if (e.code === 'EADDRINUSE') console.error(`\nEl puerto ${PORT} ya está en uso. Prueba con otro: set PORT=8092 && node servir.mjs`);
  else console.error(e);
  process.exit(1);
});
if (!fs.existsSync(path.join(ROOT, 'index.html'))) { console.error(`No encuentro ${ROOT}\\index.html. Descomprime el zip completo y ejecuta servir.mjs desde su carpeta.`); process.exit(1); }
server.listen(PORT, HOST, () => console.log(`Estación Espacial sirviéndose en http://${HOST}:${PORT}  (carpeta ${ROOT})\nCtrl+C para detener.`));
