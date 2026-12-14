// Scénarios : node test/probe.mjs document test/cas/scenario.js — ouvre le document dans l'éditeur complet,
// puis exécute le scénario (corps d'une fonction asynchrone recevant page, call, shot, check, saveXml).
import { createRequire } from 'node:module';
import { createServer } from 'node:http';
import { readFile, mkdtemp } from 'node:fs/promises';
import { execFileSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
const { chromium } = createRequire(import.meta.url)('playwright');
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const [docFile, scriptFile] = process.argv.slice(2);
const types = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.json': 'application/json', '.webmanifest': 'application/manifest+json' };
const server = createServer(async (req, res) => {
  try {
    const p = path.join(root, req.url === '/' ? 'index.html' : decodeURIComponent(req.url.split('?')[0]));
    res.writeHead(200, { 'Content-Type': types[path.extname(p)] || 'application/octet-stream', 'Cross-Origin-Opener-Policy': 'same-origin', 'Cross-Origin-Embedder-Policy': 'require-corp' });
    res.end(await readFile(p));
  } catch { res.writeHead(404); res.end(); }
}).listen(0);
const browser = await chromium.launch();
const page = await browser.newPage({ viewport: { width: 1400, height: 900 } });
page.on('pageerror', (e) => console.log('  erreur page :', e.message));
page.on('console', (m) => { if (m.type() === 'error' && !/QObject|QRect|syscall|^\s*$/.test(m.text())) console.log('  console :', m.text().slice(0, 300)); });
await page.goto('http://localhost:' + server.address().port + '/');
await page.waitForLoadState('load');
await page.click('.segmented label:has(input[value="simple"])');
await page.setInputFiles('#file-input', path.resolve(docFile));
await page.waitForURL('**/office.html');
await page.waitForFunction(() => window.retoucheOffice?.ready || !document.getElementById('splash-actions').hidden, null, { timeout: 120000 });
if (await page.isVisible('#btn-continue')) await page.click('#btn-continue');
await page.waitForFunction(() => window.retoucheOffice.ready, null, { timeout: 120000 });
await page.waitForTimeout(2500);
const call = (cmd, args = {}) => page.evaluate(([c, a]) => window.retoucheOffice.call(c, a), [cmd, args]);
const shot = (name) => page.screenshot({ path: name });
/** Enregistre le document (téléchargement) et rend son content.xml. */
const saveXml = async () => {
  const [download] = await Promise.all([page.waitForEvent('download'), page.click('#btn-save')]);
  const file = path.join(await mkdtemp(path.join(tmpdir(), 'retouche-cas-')), download.suggestedFilename());
  await download.saveAs(file);
  return execFileSync('unzip', ['-p', file, 'content.xml']).toString();
};
let failures = 0;
const check = (ok, label) => { console.log((ok ? '  ok   ' : '  ÉCHEC ') + label); if (!ok) failures++; };
const AsyncFunction = (async () => {}).constructor;
try { await new AsyncFunction('page', 'call', 'shot', 'check', 'saveXml', await readFile(scriptFile, 'utf8'))(page, call, shot, check, saveXml); }
catch (e) { console.log('  ÉCHEC', e.message); failures++; }
await browser.close();
server.close();
console.log(failures ? failures + ' échec(s)' : 'Tout est bon.');
process.exit(failures ? 1 : 0);
