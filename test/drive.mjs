// Test du parcours Google Drive, avec un faux Drive en mémoire (aucun compte Google requis) :
//   node test/drive.mjs
// Navigateur de fichiers, ouverture par lien direct, polices du dossier Drive, enregistrement,
// protection contre l'écrasement, copie, PDF dans Drive, copie de secours, session expirée.
import { createRequire } from 'node:module';
import { spawn, execFileSync } from 'node:child_process';
import { readFileSync, writeFileSync, mkdtempSync, readdirSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
const { chromium } = createRequire(import.meta.url)('playwright');

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const fixture = (name) => readFileSync(path.join(root, 'test/fixtures', name));
const port = 8600 + Math.floor(Math.random() * 300);
const server = spawn('node', [path.join(root, 'test/serve.mjs'), String(port)]);
await new Promise((r) => setTimeout(r, 800));
const site = `http://localhost:${port}/`;
const out = mkdtempSync(path.join(tmpdir(), 'retouche-drive-'));
let failures = 0;
const check = (ok, label) => { console.log((ok ? '  ok   ' : '  ÉCHEC ') + label); if (!ok) failures++; };

// Une police quelconque du système, pour le dossier de polices.
const findFont = (dir) => { for (const n of readdirSync(dir)) { const p = path.join(dir, n); if (statSync(p).isDirectory()) { const f = findFont(p); if (f) return f; } else if (/\.ttf$/i.test(n)) return p; } return null; };
const fontFile = findFont('/usr/share/fonts/truetype');

// ---------- Faux Google Drive ----------
const FOLDER = 'application/vnd.google-apps.folder';
const ODT = 'application/vnd.oasis.opendocument.text', ODG = 'application/vnd.oasis.opendocument.graphics';
let serial = 1;
const files = new Map();
const add = (f) => { files.set(f.id, { modifiedTime: new Date(2026, 0, files.size + 1).toISOString(), headRevisionId: 'r' + serial++, starred: false, ...f }); return f.id; };
add({ id: 'f1', name: 'Cours 6e', mimeType: FOLDER, parents: ['root'] });
add({ id: 'f2', name: 'Multiplication', mimeType: FOLDER, parents: ['f1'] });
add({ id: 'd1', name: 'dessin.odt', mimeType: ODT, parents: ['f2'], content: fixture('dessin.odt'), starred: true });
add({ id: 'd2', name: 'cours.odt', mimeType: ODT, parents: ['f1'], content: fixture('cours.odt') });
add({ id: 'd3', name: 'schema.odg', mimeType: ODG, parents: ['root'], content: fixture('schema.odg') });
add({ id: 'x1', name: 'notes.txt', mimeType: 'text/plain', parents: ['root'], content: Buffer.from('rien') });
add({ id: 'pf', name: 'Polices Retouche ODF', mimeType: FOLDER, parents: ['root'] });
if (fontFile) add({ id: 'p1', name: path.basename(fontFile), mimeType: 'font/ttf', parents: ['pf'], content: readFileSync(fontFile) });
const log = [];
const view = (f) => ({ id: f.id, name: f.name, mimeType: f.mimeType, modifiedTime: f.modifiedTime, starred: f.starred, parents: f.parents, headRevisionId: f.mimeType === FOLDER ? undefined : f.headRevisionId });

function search(q) {
  let r = [...files.values()];
  let m;
  if ((m = /'([^']+)' in parents/.exec(q))) r = r.filter((f) => f.parents.includes(m[1]));
  if (/sharedWithMe=true/.test(q)) r = [];
  if (/starred=true/.test(q)) r = r.filter((f) => f.starred);
  if ((m = /name contains '([^']*)'/.exec(q))) r = r.filter((f) => f.name.toLowerCase().includes(m[1].toLowerCase()));
  if ((m = /name='([^']*)'/.exec(q))) r = r.filter((f) => f.name === m[1]);
  if (q.includes(`(mimeType='${FOLDER}' or`)) r = r.filter((f) => f.mimeType === FOLDER || f.mimeType.includes('opendocument'));
  else if (q.includes(`and mimeType='${FOLDER}'`)) r = r.filter((f) => f.mimeType === FOLDER);
  else if (q.startsWith("(mimeType='application/vnd.oasis")) r = r.filter((f) => f.mimeType.includes('opendocument'));
  return r;
}

async function fakeDrive(route) {
  const req = route.request(), url = new URL(req.url());
  const json = (body, status = 200) => route.fulfill({ status, contentType: 'application/json', headers: { 'Access-Control-Allow-Origin': '*' }, body: JSON.stringify(body) });
  if (req.headers().authorization !== 'Bearer jeton-de-test') return json({ error: { message: 'Invalid Credentials' } }, 401);
  const id = decodeURIComponent(url.pathname.split('/files/')[1] || '');
  if (url.pathname.endsWith('/drives')) return json({ drives: [] });
  if (req.method() === 'GET' && !id) return json({ files: search(url.searchParams.get('q') || '').map(view) });
  if (req.method() === 'GET') {
    const f = files.get(id);
    if (!f) return json({ error: { message: 'File not found' } }, 404);
    if (url.searchParams.get('alt') === 'media') return route.fulfill({ status: 200, headers: { 'Access-Control-Allow-Origin': '*' }, contentType: f.mimeType, body: f.content });
    return json(view(f));
  }
  if (req.method() === 'PATCH') {
    const f = files.get(id);
    f.content = req.postDataBuffer();
    f.headRevisionId = 'r' + serial++;
    f.modifiedTime = new Date().toISOString();
    log.push({ op: 'remplacement', id, name: f.name });
    return json(view(f));
  }
  if (req.method() === 'POST' && url.pathname.includes('/upload/')) {
    const raw = req.postDataBuffer();
    const boundary = '--' + /boundary=(.*)$/.exec(req.headers()['content-type'])[1];
    const parts = raw.toString('latin1').split(boundary);
    const info = JSON.parse(Buffer.from(parts[1].split('\r\n\r\n')[1], 'latin1').toString('utf8'));
    const start = raw.indexOf('\r\n\r\n', raw.indexOf(boundary, raw.indexOf(boundary) + 5)) + 4;
    const end = raw.lastIndexOf('\r\n' + boundary + '--');
    const nid = 'n' + serial++;
    add({ id: nid, name: info.name, mimeType: info.mimeType, parents: info.parents || ['root'], content: raw.subarray(start, end) });
    log.push({ op: 'création', id: nid, name: info.name, parents: info.parents });
    return json(view(files.get(nid)));
  }
  if (req.method() === 'POST') {
    const info = JSON.parse(req.postData());
    const nid = 'n' + serial++;
    add({ id: nid, parents: ['root'], ...info });
    return json(view(files.get(nid)));
  }
  return json({ error: { message: 'non géré' } }, 400);
}

// ---------- Navigateur ----------
const browser = await chromium.launch();
const context = await browser.newContext({ viewport: { width: 1400, height: 900 }, acceptDownloads: true });
await context.grantPermissions(['clipboard-read', 'clipboard-write']);
await context.route('https://www.googleapis.com/**', fakeDrive);
await context.route('https://accounts.google.com/**', (route) => route.fulfill({ status: 200, contentType: 'text/html', body: '<title>Google</title>connexion' }));
const page = await context.newPage();
page.on('pageerror', (e) => { console.log('  erreur page :', e.message); failures++; });
page.on('dialog', (d) => d.accept());
const token = () => localStorage.setItem('driveToken', JSON.stringify({ token: 'jeton-de-test', expiry: Date.now() + 3600e3 }));
await page.goto(site);
await page.evaluate(() => localStorage.setItem('googleClientId', 'test.apps.googleusercontent.com'));
await page.evaluate(token);
await page.reload();

const names = () => page.locator('#drive-list .name').allTextContents();
const waitList = async () => { await page.waitForFunction(() => document.getElementById('drive-status').textContent !== 'Chargement…'); return names(); };

// 1. Navigateur de fichiers.
await page.waitForSelector('#drive-list li');
let list = await waitList();
check(list.join('|') === 'Cours 6e|Polices Retouche ODF|schema.odg', 'Mon Drive : dossiers puis documents, sans les autres fichiers (' + list.join(', ') + ')');
await page.click('#drive-list button:has-text("Cours 6e")');
await page.waitForFunction(() => document.getElementById('drive-path').textContent.includes('Cours 6e'));
list = await waitList();
check(list.join('|') === 'Multiplication|cours.odt', 'entrée dans un dossier (' + list.join(', ') + ')');
await page.reload();
await page.waitForSelector('#drive-list li');
check((await page.textContent('#drive-path')).includes('Cours 6e') && (await waitList()).includes('cours.odt'), 'le dernier dossier est retrouvé après rechargement');
await page.fill('#drive-search', 'dess');
await page.waitForFunction(() => [...document.querySelectorAll('#drive-list .name')].some((n) => n.textContent === 'dessin.odt'));
check(true, 'la recherche trouve un document dans un sous-dossier');
await page.fill('#drive-search', '');
await page.click('#drive-views [data-view="starred"]');
await page.waitForFunction(() => document.querySelector('#drive-list .name')?.textContent === 'dessin.odt');
check(true, 'vue « Favoris »');
await page.click('#drive-views [data-view="root"]');
await page.waitForFunction(() => [...document.querySelectorAll('#drive-list .name')].some((n) => n.textContent === 'Cours 6e'));
await page.screenshot({ path: path.join(out, 'navigateur.png') });

// 2. Ouverture dans l'éditeur complet : lien direct, polices du dossier Drive.
await page.check('input[name="mode"][value="full"]');
await page.click('#drive-list button:has-text("Cours 6e")');
await page.click('#drive-list button:has-text("cours.odt")');
await page.waitForURL('**/office.html?drive=d2');
await page.waitForFunction(() => window.retoucheOffice?.ready, null, { timeout: 120000 });
check(true, 'document ouvert par son adresse directe (office.html?drive=…)');
if (fontFile) {
  await page.click('#btn-fonts');
  await page.waitForSelector('#fonts-dialog[open] #imported-fonts li');
  const fontsText = (await page.locator('#imported-fonts li').allTextContents()).join(' | ');
  check(fontsText.includes('dossier de polices de votre Drive'), 'la police du dossier Drive est chargée (' + fontsText + ')');
  await page.click('#btn-fonts-close');
}
await page.waitForTimeout(2500);

const type = async (text) => {
  await page.mouse.click(700, 500);
  await page.keyboard.press('Control+End');
  await page.keyboard.type(text, { delay: 30 });
  await page.waitForFunction(() => window.retoucheOffice.modified, null, { timeout: 15000 });
};
const textOf = (buffer, name) => {
  const p = path.join(out, name);
  writeFileSync(p, buffer);
  execFileSync('soffice', ['--headless', '--convert-to', 'txt:Text (encoded):UTF8', '--outdir', out, p], { stdio: 'ignore' });
  return readFileSync(p.replace(/\.\w+$/, '.txt'), 'utf8');
};
const saved = () => page.waitForFunction(() => !window.retoucheOffice.modified, null, { timeout: 30000 });

// 3. Enregistrement dans Drive.
await type(' PREMIER');
await page.click('#btn-save');
await saved();
check(log.at(-1)?.op === 'remplacement' && log.at(-1).id === 'd2' && textOf(files.get('d2').content, 'un.odt').includes('PREMIER'), 'enregistrement : le fichier de Drive contient la modification');

// 4. Protection contre l'écrasement : le fichier change « ailleurs », on choisit la copie.
files.get('d2').headRevisionId = 'ailleurs';
await type(' SECOND');
await page.click('#btn-save');
await page.waitForSelector('#conflict-dialog[open]');
check(true, 'fichier modifié ailleurs : la question est posée avant d\'écraser');
await page.screenshot({ path: path.join(out, 'conflit.png') });
await page.click('#conflict-dialog button[value="copy"]');
await saved();
const copy = log.at(-1);
check(copy.op === 'création' && copy.name === 'cours (copie).odt' && copy.parents[0] === 'f1', 'copie créée à côté de l\'original (' + copy.name + ')');
check(!textOf(files.get('d2').content, 'orig.odt').includes('SECOND') && textOf(files.get(copy.id).content, 'copie.odt').includes('SECOND'), 'l\'original est intact, la copie contient le travail');
check(page.url().endsWith('drive=' + copy.id) && (await page.textContent('#doc-name')) === 'cours (copie).odt', 'on continue sur la copie');

// 5. PDF dans Drive et lien direct.
await page.click('#btn-more');
await page.screenshot({ path: path.join(out, 'menu.png') });
await page.click('#popover button:has-text("PDF dans Drive")');
await page.waitForFunction(() => document.getElementById('toast').textContent.includes('.pdf'));
const pdf = [...files.values()].find((f) => f.name === 'cours (copie).pdf');
check(pdf && pdf.parents[0] === 'f1' && pdf.content.subarray(0, 4).toString() === '%PDF', 'PDF déposé dans le dossier du document');
await page.click('#btn-more');
await page.click('#popover button:has-text("lien direct")');
await page.waitForFunction(() => document.getElementById('toast').textContent.includes('Lien copié'));
check((await page.evaluate(() => navigator.clipboard.readText())).endsWith('office.html?drive=' + copy.id), 'lien direct copié');

// 6. Session Google expirée au moment d'enregistrer : reconnexion sans perdre le travail.
await type(' TROISIEME');
await page.evaluate(() => localStorage.removeItem('driveToken'));
const [tab] = await Promise.all([context.waitForEvent('page'), page.click('#btn-save')]);
check(tab.url().startsWith('https://accounts.google.com/'), 'session expirée : la connexion Google s\'ouvre dans un nouvel onglet');
await page.evaluate(token);   // la connexion aboutit
await tab.close();
await saved();
check(textOf(files.get(copy.id).content, 'trois.odt').includes('TROISIEME'), 'après reconnexion, l\'enregistrement aboutit');

// 7. Copie de secours : onglet quitté sans enregistrer, travail retrouvé à l'accueil.
await type(' QUATRIEME');
await page.evaluate(() => window.retoucheOffice.backup());
await page.waitForFunction(() => document.getElementById('doc-state').textContent.includes('copie de secours'), null, { timeout: 15000 });
await page.goto(site);
await page.waitForSelector('#recovery:not([hidden])');
check((await page.textContent('#recovery-text')).includes('cours (copie).odt'), 'accueil : travail non enregistré retrouvé');
check((await page.locator('#recent-list .name').allTextContents())[0] === 'cours (copie).odt', 'accueil : derniers documents ouverts');
await page.screenshot({ path: path.join(out, 'accueil.png'), fullPage: true });
await page.click('#btn-recover');
await page.waitForFunction(() => window.retoucheOffice?.ready, null, { timeout: 120000 });
check(await page.evaluate(() => window.retoucheOffice.modified), 'le travail repris est signalé comme non enregistré');
await page.click('#btn-save');
await saved();
check(textOf(files.get(copy.id).content, 'quatre.odt').includes('QUATRIEME'), 'le travail repris est bien enregistré');

// 8. Lien direct sans connexion : on propose de se connecter.
await page.evaluate(() => localStorage.removeItem('driveToken'));
await page.goto(site + 'office.html?drive=d1');
await page.waitForSelector('#btn-connect:not([hidden])');
check(true, 'lien direct sans session : bouton de connexion');

console.log('captures et fichiers :', out);
await browser.close();
server.kill();
console.log(failures ? failures + ' échec(s)' : 'Tout est bon.');
process.exit(failures ? 1 : 0);
