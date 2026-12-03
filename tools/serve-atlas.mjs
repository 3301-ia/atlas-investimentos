// Servidor estático mínimo para abrir o atlas-ui localmente.
// Uso: node tools/serve-atlas.mjs [porta]   (root = atlas-ui/)
import { createServer } from 'node:http';
import { readFile, stat } from 'node:fs/promises';
import { extname, join, normalize } from 'node:path';
import { fileURLToPath } from 'node:url';

// raiz opcional no 3o argumento (para servir relatorios/ tambem)
const ROOT = process.argv[3]
  ? fileURLToPath(new URL('../' + process.argv[3].replace(/^\.?\//, '') + '/', import.meta.url))
  : fileURLToPath(new URL('../atlas-ui/', import.meta.url));
const PORTA = Number(process.argv[2] || 8123);
const TIPOS = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8', '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml', '.png': 'image/png', '.jpg': 'image/jpeg',
  '.webp': 'image/webp', '.mp4': 'video/mp4', '.woff2': 'font/woff2',
  '.pdf': 'application/pdf'
};

createServer(async (req, res) => {
  try {
    let p = decodeURIComponent(new URL(req.url, 'http://x').pathname);
    if (p.endsWith('/')) p += 'index.html';
    const alvo = join(ROOT, normalize(p).replace(/^([/\\])+/, ''));
    if (!alvo.startsWith(ROOT)) { res.writeHead(403).end('fora do projecto'); return; }
    const s = await stat(alvo);
    if (!s.isFile()) { res.writeHead(404).end('nao e ficheiro'); return; }
    const corpo = await readFile(alvo);
    res.writeHead(200, { 'Content-Type': TIPOS[extname(alvo)] || 'application/octet-stream', 'Cache-Control': 'no-store' });
    res.end(corpo);
  } catch {
    res.writeHead(404, { 'Content-Type': 'text/plain' }).end('nao encontrado');
  }
}).listen(PORTA, '127.0.0.1', () => console.log('atlas-ui em http://127.0.0.1:' + PORTA));
