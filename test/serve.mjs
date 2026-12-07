// Petit serveur local pour essayer le site : node test/serve.mjs [port]
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const port = Number(process.argv[2]) || 8000;
const types = { '.html': 'text/html', '.js': 'text/javascript', '.mjs': 'text/javascript', '.css': 'text/css' };
createServer(async (req, res) => {
  try {
    let p = path.normalize(path.join(root, decodeURIComponent(req.url.split('?')[0])));
    if (!p.startsWith(root)) throw new Error('hors du site');
    if (p.endsWith(path.sep) || p === root) p = path.join(p, 'index.html');
    res.writeHead(200, {
      'Content-Type': types[path.extname(p)] || 'application/octet-stream',
      'Cross-Origin-Opener-Policy': 'same-origin',
      'Cross-Origin-Embedder-Policy': 'require-corp',
    });
    res.end(await readFile(p));
  } catch { res.writeHead(404); res.end(); }
}).listen(port, () => console.log('http://localhost:' + port));
