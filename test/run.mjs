// Test de bout en bout : ouvre de vrais fichiers LibreOffice dans la page,
// corrige des coquilles via l'interface, enregistre, puis vérifie le résultat
// avec LibreOffice lui-même. Usage : node test/run.mjs
import { createRequire } from 'node:module';
const { chromium } = createRequire(import.meta.url)('playwright');
import { createServer } from 'node:http';
import { readFile, mkdtemp, writeFile } from 'node:fs/promises';
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const types = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css' };
const server = createServer(async (req, res) => {
  try {
    const p = path.join(root, req.url === '/' ? 'index.html' : decodeURIComponent(req.url.split('?')[0]));
    res.writeHead(200, { 'Content-Type': types[path.extname(p)] || 'application/octet-stream', 'Cross-Origin-Opener-Policy': 'same-origin', 'Cross-Origin-Embedder-Policy': 'require-corp' });
    res.end(await readFile(p));
  } catch { res.writeHead(404); res.end(); }
}).listen(0);
const url = 'http://localhost:' + server.address().port + '/';
const out = await mkdtemp(path.join(tmpdir(), 'retouche-'));
let failures = 0;
const check = (ok, label) => { console.log((ok ? '  ok   ' : '  ÉCHEC ') + label); if (!ok) failures++; };

const browser = await chromium.launch();
const page = await browser.newPage();
page.on('pageerror', (e) => { console.log('  erreur page :', e.message); failures++; });
page.on('console', (m) => { if (m.type() === 'error') { console.log('  console :', m.text()); failures++; } });

async function edit(find, replace) {
  const para = page.locator('.para', { hasText: find }).first();
  await para.click();
  const area = page.locator('.para.editing textarea');
  await area.fill((await area.inputValue()).replace(find, replace));
  await area.press('Enter');
}

async function roundTrip(fixture, edits, expected, unexpected) {
  console.log(fixture);
  await page.goto(url);
  await page.click('.segmented label:has(input[value="quick"])');
  await page.setInputFiles('#file-input', path.join(root, 'test/fixtures', fixture));
  await page.waitForSelector('.para');
  for (const [a, b] of edits) await edit(a, b);
  check(await page.locator('.para.modified').count() === edits.length, edits.length + ' paragraphes marqués modifiés');
  const [download] = await Promise.all([page.waitForEvent('download'), page.click('#btn-save')]);
  const saved = path.join(out, fixture);
  await download.saveAs(saved);

  // 1. LibreOffice rouvre le fichier et y lit le texte corrigé.
  // (Export texte pour Writer ; pour Draw, export PDF puis extraction du texte.)
  const base = saved.replace(/\.\w+$/, '');
  let text;
  if (fixture.endsWith('.odt')) {
    execFileSync('soffice', ['--headless', '--convert-to', 'txt:Text (encoded):UTF8', '--outdir', out, saved], { stdio: 'ignore' });
    text = (await readFile(base + '.txt')).toString();
  } else {
    execFileSync('soffice', ['--headless', '--convert-to', 'pdf', '--outdir', out, saved], { stdio: 'ignore' });
    text = execFileSync('pdftotext', [base + '.pdf', '-']).toString();
  }
  for (const s of expected) check(text.includes(s), 'LibreOffice lit « ' + s + ' »');
  for (const s of unexpected) check(!text.includes(s), 'la coquille « ' + s + ' » a disparu');

  // 2. Tout ce qui n'est pas content.xml est resté identique, mimetype en tête et non compressé.
  const py = `
import zipfile, sys, json
a, b = zipfile.ZipFile(sys.argv[1]), zipfile.ZipFile(sys.argv[2])
diff = [n for n in a.namelist() if not n.endswith('/') and n != 'content.xml' and a.read(n) != b.read(n)]
first = b.infolist()[0]
print(json.dumps({'diff': diff, 'missing': sorted(set(a.namelist()) - set(b.namelist())),
  'mimeFirst': first.filename == 'mimetype' and first.compress_type == 0}))`;
  const script = path.join(out, 'cmp.py');
  await writeFile(script, py);
  const r = JSON.parse(execFileSync('python3', [script, path.join(root, 'test/fixtures', fixture), saved]).toString());
  check(r.diff.length === 0 && r.missing.length === 0, 'les autres fichiers du document sont intacts ' + JSON.stringify(r.diff.concat(r.missing)));
  check(r.mimeFirst, 'mimetype en premier et non compressé');
  return saved;
}

await roundTrip('cours.odt', [
  ['strcture', 'structure'],                 // dans un passage en gras
  ['élémant', 'élément'],                    // dans une liste
  ['Celule', 'Cellule'],                     // dans un tableau
  ['trois espaces', 'trois    espaces'],     // espaces multiples à préserver
  ['Les volcans', 'Les volcans actifs'],     // ajout en fin de titre
], ['structure géologique', 'Premier élément', 'Cellule deux', 'trois    espaces', 'Les volcans actifs', 'mc2', 'ligne deux après retour', '<caractères> spéciaux « é à ü »'],
['strcture', 'élémant', 'Celule']);

await roundTrip('schema.odg', [['magmatiqe', 'magmatique'], ['shématique', 'schématique']], ['magmatique', 'Cratère', 'schématique', 'Pacifique'], ['magmatiqe', 'shématique']);

// 3. La mise en forme autour de la correction est conservée (le gras reste un seul passage).
await page.goto(url);
await page.click('.segmented label:has(input[value="quick"])');
await page.setInputFiles('#file-input', path.join(out, 'cours.odt'));
await page.waitForSelector('.para');
const spans = await page.evaluate(() => {
  const p = window.retoucheOdf.current.doc.paragraphs.find((x) => x.text.includes('structure'));
  return [...p.el.children].map((c) => c.textContent);
});
check(spans.includes('structure géologique'), 'le passage en gras « structure géologique » est toujours un seul bloc');
// 4. Annuler ne modifie rien ; rétablir l'original non plus.
const para = page.locator('.para', { hasText: 'Paragraphe intact' });
await para.click();
await page.locator('.para.editing textarea').fill('autre chose');
await page.locator('.para.editing textarea').press('Escape');
check(await page.locator('.para.modified').count() === 0 && await page.locator('#btn-save').isDisabled(), 'Échap annule la saisie');

await page.setViewportSize({ width: 390, height: 800 });
await page.locator('.para', { hasText: 'structure' }).click();
await page.screenshot({ path: path.join(out, 'mobile.png') });
console.log('capture :', path.join(out, 'mobile.png'));

// 5. Lignes en trop : suppression et ajout de paragraphes dans un document existant.
await page.locator('.para.editing textarea').press('Escape');
const countBefore = await page.locator('.para').count();
await page.locator('.para', { hasText: 'Paragraphe intact' }).click();
await page.locator('.para.editing button', { hasText: 'Paragraphe' }).first().dispatchEvent('pointerdown');
await page.locator('.para.editing textarea').fill('Ligne ajoutée');
await page.locator('.para.editing textarea').press('Enter');
check(await page.locator('.para').count() === countBefore + 1, 'paragraphe ajouté');
page.once('dialog', (d) => d.accept());
await page.locator('.para', { hasText: 'Ligne un' }).click();
await page.locator('.para.editing button', { hasText: 'Supprimer' }).dispatchEvent('pointerdown');
check(await page.locator('.para').count() === countBefore, 'paragraphe supprimé');
{
  const [download] = await Promise.all([page.waitForEvent('download'), page.click('#btn-save')]);
  const file = path.join(out, 'structure.odt');
  await download.saveAs(file);
  execFileSync('soffice', ['--headless', '--convert-to', 'txt:Text (encoded):UTF8', '--outdir', out, file], { stdio: 'ignore' });
  const text = readFileSync(path.join(out, 'structure.txt'), 'utf8');
  check(text.includes('Ligne ajoutée') && !text.includes('Ligne un') && text.includes('Paragraphe intact'), 'LibreOffice relit le document : ajout et suppression présents');
}

// 6. Nouveau document dans l'éditeur léger (cas du téléphone).
await page.goto(url);
await page.click('.segmented label:has(input[value="quick"])');
page.on('dialog', (d) => d.accept(d.type() === 'prompt' ? 'Ma fiche' : undefined));
await page.click('#new-cards [data-new="odt"]');
await page.waitForSelector('.para');
check(await page.locator('.para').count() === 2, 'nouveau document : un titre et un paragraphe vides');
await page.locator('.para').first().click();
await page.locator('.para.editing textarea').fill('Les fractions');
await page.locator('.para.editing textarea').press('Enter');   // enchaîne sur un paragraphe de texte
await page.locator('.para.editing textarea').fill('Premier paragraphe.');
await page.locator('.para.editing button', { hasText: 'Titre de partie' }).dispatchEvent('pointerdown');
await page.locator('.para.editing textarea').fill('Exercices');
await page.locator('.para.editing textarea').press('Enter');
await page.locator('.para.editing textarea').fill('Calcule 1/2 + 1/4.');
await page.locator('.para.editing button', { hasText: 'OK' }).dispatchEvent('pointerdown');
await page.screenshot({ path: path.join(out, 'nouveau-mobile.png') });
{
  const [download] = await Promise.all([page.waitForEvent('download'), page.click('#btn-save')]);
  check(download.suggestedFilename() === 'Ma fiche.odt', 'nouveau document nommé à l\'enregistrement (' + download.suggestedFilename() + ')');
  const file = path.join(out, 'nouveau.odt');
  await download.saveAs(file);
  execFileSync('soffice', ['--headless', '--convert-to', 'txt:Text (encoded):UTF8', '--outdir', out, file], { stdio: 'ignore' });
  const text = readFileSync(path.join(out, 'nouveau.txt'), 'utf8');
  check(/Les fractions\s+Premier paragraphe\.\s+Exercices\s+Calcule 1\/2 \+ 1\/4\./.test(text) && !text.includes('Sous-partie'), 'LibreOffice relit le nouveau document, dans l\'ordre');
  const xml = execFileSync('unzip', ['-p', file, 'content.xml']).toString();
  check(xml.includes('text:style-name="Title">Les fractions') && /<text:h text:style-name="Heading_20_1"[^>]*>Exercices/.test(xml), 'titre et titre de partie portent les bons styles');
}

await browser.close();
server.close();
console.log(failures ? failures + ' échec(s)' : 'Tout est bon.');
process.exit(failures ? 1 : 0);
