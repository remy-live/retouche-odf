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
add({ id: 'mf', name: 'Modèles Retouche ODF', mimeType: FOLDER, parents: ['f1'] });
add({ id: 'm1', name: 'Modèle de fiche.odt', mimeType: ODT, parents: ['mf'], content: fixture('cours.odt') });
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
  if (req.method() === 'GET' && id.includes('/revisions')) {
    const [fileId, , revisionId] = id.split('/');
    const f = files.get(fileId);
    const all = [...(f.history || []), { id: f.headRevisionId, modifiedTime: f.modifiedTime, content: f.content }];
    if (!revisionId) return json({ revisions: all.map((r) => ({ id: r.id, modifiedTime: r.modifiedTime, size: String(r.content.length), lastModifyingUser: { displayName: 'Professeur Test' } })) });
    return route.fulfill({ status: 200, headers: { 'Access-Control-Allow-Origin': '*' }, contentType: f.mimeType, body: all.find((r) => r.id === revisionId).content });
  }
  if (req.method() === 'GET') {
    const f = files.get(id);
    if (!f) return json({ error: { message: 'File not found' } }, 404);
    if (url.searchParams.get('alt') === 'media') return route.fulfill({ status: 200, headers: { 'Access-Control-Allow-Origin': '*' }, contentType: f.mimeType, body: f.content });
    return json(view(f));
  }
  if (req.method() === 'PATCH' && !url.pathname.includes('/upload/')) {
    const f = files.get(id);
    f.name = JSON.parse(req.postData()).name;
    f.modifiedTime = new Date().toISOString();
    log.push({ op: 'renommage', id, name: f.name });
    return json(view(f));
  }
  if (req.method() === 'PATCH') {
    const f = files.get(id);
    (f.history ||= []).push({ id: f.headRevisionId, modifiedTime: f.modifiedTime, content: f.content });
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
let promptAnswer = null;
page.on('dialog', (d) => d.accept(d.type() === 'prompt' ? (promptAnswer ?? d.defaultValue()) : undefined));
const token = () => localStorage.setItem('driveToken', JSON.stringify({ token: 'jeton-de-test', expiry: Date.now() + 3600e3 }));
await page.goto(site);
await page.evaluate(() => localStorage.setItem('googleClientId', 'test.apps.googleusercontent.com'));
await page.evaluate(token);
await page.reload();

const names = () => page.locator('#drive-list .label').allTextContents();
const waitList = async () => { await page.waitForTimeout(150); await page.waitForFunction(() => document.getElementById('drive-status').textContent !== 'Chargement…' && !document.getElementById('drive-list').classList.contains('loading')); return names(); };

// Un dossier de l'ordinateur simulé (stockage privé du navigateur) à la place du sélecteur de dossiers.
await page.evaluate(async (bytes) => {
  const dir = await (await navigator.storage.getDirectory()).getDirectoryHandle('Cours', { create: true });
  const sub = await dir.getDirectoryHandle('Géométrie', { create: true });
  const w = await (await sub.getFileHandle('local.odt', { create: true })).createWritable();
  await w.write(new Uint8Array(bytes)); await w.close();
}, [...fixture('cours.odt')]);
await context.addInitScript(() => { window.showDirectoryPicker = async () => (await navigator.storage.getDirectory()).getDirectoryHandle('Cours'); });
await page.reload();

// 1. Navigateur de fichiers.
check(await page.isVisible('#new-cards') && (await page.locator('#new-cards .title').allTextContents()).join('|') === 'Texte|Dessin|Classeur|Présentation|Depuis un modèle', 'accueil : cartes « Nouveau document »');
await page.click('#places [data-view="root"]');
await page.waitForSelector('#drive-list li');
let list = await waitList();
check(list.join('|') === 'Cours 6e|Polices Retouche ODF|schema.odg', 'Mon Drive : dossiers puis documents, sans les autres fichiers (' + list.join(', ') + ')');
await page.click('#drive-list button:has-text("Cours 6e")');
await page.waitForFunction(() => document.getElementById('drive-path').textContent.includes('Cours 6e'));
list = await waitList();
check(list.join('|') === 'Modèles Retouche ODF|Multiplication|cours.odt', 'entrée dans un dossier (' + list.join(', ') + ')');
await page.reload();
await page.waitForSelector('#drive-list li');
check((await page.textContent('#drive-path')).includes('Cours 6e') && (await waitList()).includes('cours.odt'), 'le dernier dossier est retrouvé après rechargement');
await page.fill('#drive-search', 'dess');
await page.waitForFunction(() => [...document.querySelectorAll('#drive-list .label')].some((n) => n.textContent === 'dessin.odt'));
check(true, 'la recherche trouve un document dans un sous-dossier');
await page.fill('#drive-search', '');
await page.click('#places [data-view="starred"]');
await page.waitForFunction(() => document.querySelector('#drive-list .label')?.textContent === 'dessin.odt');
check(true, 'vue « Favoris »');
await page.click('#places [data-view="root"]');
await page.waitForFunction(() => [...document.querySelectorAll('#drive-list .label')].some((n) => n.textContent === 'Cours 6e'));
await page.screenshot({ path: path.join(out, 'navigateur.png') });

// 2. Ouverture dans l'éditeur complet : lien direct, polices du dossier Drive.
await page.click('.segmented label:has(input[value="simple"])');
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

// 4 bis. Renommer en cliquant sur le nom.
const renameTo = async (answer) => {
  promptAnswer = answer;
  const before = log.length;
  await page.click('#doc-name');
  for (let i = 0; i < 50 && log.length === before; i++) await page.waitForTimeout(100);
  await page.waitForFunction((n) => document.getElementById('doc-name').textContent === n + '.odt', answer);
  promptAnswer = null;
};
await renameTo('volcans');
check(log.at(-1).op === 'renommage' && files.get(copy.id).name === 'volcans.odt' && (await page.textContent('#doc-name')) === 'volcans.odt', 'clic sur le nom : fichier renommé dans Drive, extension conservée');
await renameTo('cours (copie)');
check(files.get(copy.id).name === 'cours (copie).odt', 'second renommage');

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
await page.click('#places [data-view="home"]');
await page.waitForSelector('#recent-list .title');
check((await page.locator('#recent-list .title').allTextContents())[0] === 'cours (copie).odt', 'accueil : historique des documents ouverts');
await page.screenshot({ path: path.join(out, 'accueil.png'), fullPage: true });
await page.click('#btn-recover');
await page.waitForFunction(() => window.retoucheOffice?.ready, null, { timeout: 120000 });
check(await page.evaluate(() => window.retoucheOffice.modified), 'le travail repris est signalé comme non enregistré');
await page.click('#btn-save');
await saved();
check(textOf(files.get(copy.id).content, 'quatre.odt').includes('QUATRIEME'), 'le travail repris est bien enregistré');

// 8. Nouveau document créé depuis un dossier Drive : il s'y enregistre.
await page.goto(site);
await page.click('#places [data-view="root"]');
await page.click('#drive-list button:has-text("Cours 6e")');
await page.waitForFunction(() => document.getElementById('drive-path').textContent.includes('Cours 6e'));
await waitList();
await page.click('#places [data-view="starred"]');
await page.waitForFunction(() => document.querySelector('#drive-list .label')?.textContent === 'dessin.odt');
await page.click('#nav-back');
await page.waitForFunction(() => document.getElementById('drive-path').textContent.includes('Cours 6e'));
check(true, 'bouton « précédent » : retour au dossier quitté');
await page.click('#btn-new');
await page.click('#menu button:has-text("Texte")');
await page.waitForFunction(() => window.retoucheOffice?.ready, null, { timeout: 120000 });
await page.waitForTimeout(2500);
await type('NOUVEAU DOCUMENT');
await page.click('#btn-save');
await saved();
const created = log.at(-1);
check(created.op === 'création' && created.name === 'Sans titre.odt' && created.parents[0] === 'f1' && textOf(files.get(created.id).content, 'nouveau.odt').includes('NOUVEAU DOCUMENT'), 'nouveau texte enregistré dans le dossier Drive d\'origine (' + created.name + ')');

// 9. Nouveau document depuis un modèle du Drive.
await page.goto(site);
await page.click('#places [data-view="home"]');
await page.click('#new-cards [data-new="tpl"]');
await page.click('#templates-list button:has-text("Modèle de fiche.odt")');
await page.waitForFunction(() => window.retoucheOffice?.ready, null, { timeout: 120000 });
await page.waitForTimeout(2000);
const before = log.length;
await page.click('#btn-save');
while (log.length === before) await page.waitForTimeout(300);
check(log.at(-1).op === 'création' && textOf(files.get(log.at(-1).id).content, 'modele.odt').includes('volcans') && log.filter((l) => l.id === 'm1').length === 0, 'document créé depuis un modèle, modèle intact');

// 10. Dossier de l'ordinateur : parcours, ouverture, enregistrement sur place, dernier emplacement.
await page.goto(site);
await page.click('#btn-add-folder');
await page.waitForFunction(() => [...document.querySelectorAll('#drive-list .label')].some((n) => n.textContent === 'Géométrie'));
await page.click('#drive-list button:has-text("Géométrie")');
await page.waitForFunction(() => [...document.querySelectorAll('#drive-list .label')].some((n) => n.textContent === 'local.odt'));
check(true, 'dossier de l\'ordinateur parcouru');
await page.reload();
await page.waitForFunction(() => [...document.querySelectorAll('#drive-list .label')].some((n) => n.textContent === 'local.odt'));
check((await page.textContent('#drive-path')).includes('Géométrie'), 'le dernier dossier de l\'ordinateur est retrouvé');
await page.screenshot({ path: path.join(out, 'local.png') });
await page.click('#drive-list button:has-text("local.odt")');
await page.waitForFunction(() => window.retoucheOffice?.ready, null, { timeout: 120000 });
await page.waitForTimeout(2500);
await type(' SURPLACE');
await page.click('#btn-save');
await saved();
const localBytes = await page.evaluate(async () => {
  const dir = await (await (await navigator.storage.getDirectory()).getDirectoryHandle('Cours')).getDirectoryHandle('Géométrie');
  return [...new Uint8Array(await (await (await dir.getFileHandle('local.odt')).getFile()).arrayBuffer())];
});
check(textOf(Buffer.from(localBytes), 'local.odt').includes('SURPLACE'), 'fichier de l\'ordinateur enregistré sur place');
await page.goto(site);
await page.click('#places [data-view="home"]');
await page.waitForSelector('#recent-list .title');
check((await page.locator('#recent-list .title').allTextContents())[0] === 'local.odt' && (await page.textContent('#recent-list .badge')) === 'Ordinateur', 'historique commun ordinateur + Drive');
await page.fill('#drive-search', 'loca');
await page.waitForFunction(() => [...document.querySelectorAll('#drive-list .label')].some((n) => n.textContent === 'local.odt'));
check(true, 'la recherche couvre aussi les dossiers de l\'ordinateur');
await page.fill('#drive-search', '');
await page.screenshot({ path: path.join(out, 'accueil-nouveau.png'), fullPage: true });

// 10 quater. Arrivée depuis Google Drive (« Ouvrir avec ») : le paramètre state désigne le document.
await page.goto(site + '?state=' + encodeURIComponent(JSON.stringify({ ids: ['d3'], action: 'open', userId: '1' })));
await page.waitForURL('**/office.html?drive=d3');
await page.waitForFunction(() => window.retoucheOffice?.ready, null, { timeout: 120000 });
check((await page.textContent('#doc-name')) === 'schema.odg', '« Ouvrir avec » depuis Drive : le document désigné s\'ouvre (schema.odg)');
// Manifeste de l'application installable : lisible, avec icônes et prise en charge des fichiers ODF.
const manifest = await page.evaluate(async () => (await fetch(document.querySelector('link[rel="manifest"]').href)).json());
const iconsOk = await page.evaluate(async (list) => (await Promise.all(list.map((i) => fetch(i.src).then((r) => r.ok)))).every(Boolean), manifest.icons);
check(manifest.display === 'standalone' && iconsOk && Object.values(manifest.file_handlers[0].accept).flat().includes('.odt'), 'manifeste d\'application : icônes présentes, fichiers ODF déclarés');

// 10 ter. Export PDF de tout un dossier Drive : un PDF par document, déposé dans le dossier.
await page.goto(site);
await page.click('#places [data-view="root"]');
await page.click('#drive-list button:has-text("Cours 6e")');
await page.waitForSelector('#btn-batch:not([hidden])');
const docsInFolder = [...files.values()].filter((f) => f.parents.includes('f1') && f.mimeType.includes('opendocument')).map((f) => f.name);
const logStart = log.length;
await page.click('#btn-batch');
await page.waitForURL('**/office.html?lot=1');
await page.waitForFunction(() => window.retoucheBatch, null, { timeout: 240000 });
const result = await page.evaluate(() => window.retoucheBatch);
const made = log.slice(logStart).filter((l) => /\.pdf$/.test(l.name));
check(result.done.length === docsInFolder.length && result.failed.length === 0 && result.zipped.length === 0, 'export du dossier : ' + result.done.length + ' PDF pour ' + docsInFolder.length + ' documents (' + result.done.join(', ') + ')');
check(made.length === docsInFolder.length && made.every((l) => files.get(l.id).parents[0] === 'f1' && files.get(l.id).content.subarray(0, 4).toString() === '%PDF'), 'les PDF sont déposés dans le dossier Drive, à côté des documents');
check((await page.textContent('#splash-title')).startsWith('Export terminé'), 'le bilan de l\'export est affiché (' + (await page.textContent('#splash-text')).slice(0, 80) + '…)');
await page.screenshot({ path: path.join(out, 'export-dossier.png') });

// 10 ter (suite). Même export pour un dossier de l'ordinateur : le PDF est écrit à côté du document.
await page.goto(site);
await page.click('#places button:has(span:text-is("Cours"))');
await page.click('#drive-list button:has-text("Géométrie")');
await page.waitForSelector('#btn-batch:not([hidden])');
await page.click('#btn-batch');
await page.waitForURL('**/office.html?lot=1');
await page.waitForFunction(() => window.retoucheBatch, null, { timeout: 240000 });
const localPdf = await page.evaluate(async () => {
  const dir = await (await (await navigator.storage.getDirectory()).getDirectoryHandle('Cours')).getDirectoryHandle('Géométrie');
  const names = [];
  for await (const name of dir.keys()) names.push(name);
  const head = names.includes('local.pdf') ? new TextDecoder().decode((await (await (await dir.getFileHandle('local.pdf')).getFile()).arrayBuffer()).slice(0, 4)) : '';
  return { names, head, result: window.retoucheBatch };
});
check(localPdf.head === '%PDF' && localPdf.result.done.join() === 'local.pdf' && localPdf.result.zipped.length === 0, 'export d\'un dossier de l\'ordinateur : local.pdf écrit à côté du document (' + localPdf.names.join(', ') + ')');

// 10 bis. Versions précédentes : on rouvre la version d'origine de cours.odt, puis on l'enregistre.
await page.goto(site + 'office.html?drive=d2');
await page.waitForFunction(() => window.retoucheOffice?.ready, null, { timeout: 120000 });
await page.click('#btn-more');
await page.click('#popover button:has-text("Versions précédentes")');
await page.waitForSelector('#versions-list li button');
const versions = await page.locator('#versions-list li').allTextContents();
check(versions.length === 2 && versions[0].includes('version actuelle') && versions[0].includes('Professeur Test'), 'versions précédentes : la liste montre la version actuelle et l\'ancienne (' + versions.length + ')');
await Promise.all([page.waitForEvent('load'), page.click('#versions-list li button')]);
await page.waitForFunction(() => window.retoucheOffice?.ready, null, { timeout: 120000 });
check(await page.evaluate(() => window.retoucheOffice.modified), 'l\'ancienne version est rouverte, signalée comme non enregistrée');
check(textOf(files.get('d2').content, 'avant.odt').includes('PREMIER'), 'tant qu\'on n\'enregistre pas, Drive garde la version actuelle');
await page.waitForTimeout(1500);
await page.click('#btn-save');
if (await page.isVisible('#conflict-dialog[open]')) await page.click('#conflict-dialog button[value="replace"]');
await saved();
check(!textOf(files.get('d2').content, 'restaure.odt').includes('PREMIER') && textOf(files.get('d2').content, 'restaure.odt').includes('volcan'), 'après enregistrement, Drive contient la version restaurée');

// 11. Lien direct sans connexion : on propose de se connecter.
await page.evaluate(() => localStorage.removeItem('driveToken'));
await page.goto(site + 'office.html?drive=d1');
await page.waitForSelector('#btn-connect:not([hidden])');
check(true, 'lien direct sans session : bouton de connexion');

console.log('captures et fichiers :', out);
await browser.close();
server.kill();
console.log(failures ? failures + ' échec(s)' : 'Tout est bon.');
process.exit(failures ? 1 : 0);
