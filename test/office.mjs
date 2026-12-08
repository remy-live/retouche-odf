// Test de l'éditeur complet (LibreOffice WebAssembly) :
//   node test/office.mjs [document] [--font fichier.ttf]... [--ref reference.pdf]
// Ouvre le document, exporte un PDF, tape du texte, enregistre, puis vérifie
// le fichier obtenu avec LibreOffice de bureau. Avec --ref, compare aussi le
// PDF exporté à un PDF de référence, page par page.
import { createRequire } from 'node:module';
import { createServer } from 'node:http';
import { readFile, mkdtemp } from 'node:fs/promises';
import { execFileSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
const { chromium } = createRequire(import.meta.url)('playwright');

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const args = process.argv.slice(2);
const fontFiles = [], opts = {};
let docFile = path.join(root, 'test/fixtures/cours.odt');
for (let i = 0; i < args.length; i++) {
  if (args[i] === '--font') fontFiles.push(path.resolve(args[++i]));
  else if (args[i] === '--ref') opts.ref = path.resolve(args[++i]);
  else if (args[i] === '--url') opts.url = args[++i]; // tester un site déjà en ligne plutôt que le dossier local
  else docFile = path.resolve(args[i]);
}

const types = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css' };
const server = createServer(async (req, res) => {
  try {
    const p = path.join(root, req.url === '/' ? 'index.html' : decodeURIComponent(req.url.split('?')[0]));
    res.writeHead(200, { 'Content-Type': types[path.extname(p)] || 'application/octet-stream', 'Cross-Origin-Opener-Policy': 'same-origin', 'Cross-Origin-Embedder-Policy': 'require-corp' });
    res.end(await readFile(p));
  } catch { res.writeHead(404); res.end(); }
}).listen(0);
const url = opts.url || 'http://localhost:' + server.address().port + '/';
const out = await mkdtemp(path.join(tmpdir(), 'retouche-office-'));
let failures = 0;
const check = (ok, label) => { console.log((ok ? '  ok   ' : '  ÉCHEC ') + label); if (!ok) failures++; };

const browser = await chromium.launch();
const page = await browser.newPage({ viewport: { width: 1400, height: 900 } });
page.on('pageerror', (e) => { console.log('  erreur page :', e.message); failures++; });
page.on('console', (m) => { if (m.type() === 'error' || /Error|exception/i.test(m.text())) console.log('  console :', m.text().slice(0, 300)); });

await page.goto(url);
// Sur un hébergement sans en-têtes COOP/COEP, la page se recharge une fois pour s'isoler.
await page.waitForFunction(() => window.crossOriginIsolated, null, { timeout: 30000 });
await page.waitForLoadState('load');
await page.click('.segmented label:has(input[value="simple"])');
await page.setInputFiles('#file-input', docFile);
await page.waitForURL('**/office.html');

// Polices : soit tout est disponible et LibreOffice démarre, soit l'écran des polices manquantes s'affiche.
await page.waitForFunction(() => window.retoucheOffice?.ready || !document.getElementById('splash-actions').hidden, null, { timeout: 90000 }).catch(async () => { console.log('  blocage :', (await page.textContent('#splash')).replace(/\s+/g, ' ')); process.exit(1); });
if (!await page.evaluate(() => window.retoucheOffice.ready)) {
  console.log('  polices manquantes :', await page.textContent('#splash-text'));
  if (fontFiles.length) {
    await page.setInputFiles('#font-input', fontFiles);
    await page.waitForFunction(() => !document.getElementById('toast').hidden);
    console.log('  après import :', await page.evaluate(() => window.retoucheOffice.ready || document.getElementById('splash-actions').hidden ? 'démarrage' : document.getElementById('splash-text').textContent));
  }
  if (await page.isVisible('#btn-continue')) await page.click('#btn-continue');
}
const t0 = Date.now();
await page.waitForFunction(() => window.retoucheOffice.ready, null, { timeout: 120000 }).catch(async () => { console.log('  blocage :', await page.textContent('#splash')); process.exit(1); });
check(true, 'LibreOffice a ouvert le document (' + Math.round((Date.now() - t0) / 1000) + ' s)');
await page.click('#btn-fonts');
console.log('  polices :', (await page.locator('#doc-fonts li').allTextContents()).join(' | '));
await page.click('#btn-fonts-close');
await page.waitForTimeout(3000);
await page.screenshot({ path: path.join(out, 'editeur.png') });
console.log('  capture :', path.join(out, 'editeur.png'));

// Interface épurée par défaut, interface LibreOffice complète sur demande, annulation.
await page.click('label.switch');
await page.waitForTimeout(2500);
await page.screenshot({ path: path.join(out, 'interface-complete.png') });
await page.click('label.switch');
await page.waitForTimeout(2500);
await page.mouse.click(700, 500);
await page.keyboard.type('ZZZ', { delay: 30 });
await page.waitForFunction(() => window.retoucheOffice.modified, null, { timeout: 15000 }).catch(() => {});
for (let i = 0; i < 3; i++) await page.click('#tools button[title="Annuler"]');
await page.waitForTimeout(1000);

// Export PDF.
let [download] = await Promise.all([page.waitForEvent('download'), page.click('#btn-pdf')]);
const pdf = path.join(out, 'export.pdf');
await download.saveAs(pdf);
const pages = (file) => Number(/Pages:\s+(\d+)/.exec(execFileSync('pdfinfo', [file]).toString())[1]);
check(pages(pdf) > 0, 'export PDF : ' + pages(pdf) + ' page(s)');
if (opts.ref) {
  check(pages(pdf) === pages(opts.ref), 'même nombre de pages que la référence (' + pages(opts.ref) + ')');
  execFileSync('pdftoppm', ['-r', '60', '-png', pdf, path.join(out, 'a')]);
  execFileSync('pdftoppm', ['-r', '60', '-png', opts.ref, path.join(out, 'b')]);
  const py = `
import sys, glob
from PIL import Image, ImageChops
worst = 0
for a in sorted(glob.glob(sys.argv[1] + '/a-*.png')):
    x, y = Image.open(a).convert('L'), Image.open(a.replace('/a-', '/b-')).convert('L')
    d = ImageChops.difference(x, y).point(lambda v: 255 if v > 60 else 0)
    worst = max(worst, 100 * d.histogram()[255] / (x.width * x.height))
print(round(worst, 2))`;
  const worst = Number(execFileSync('python3', ['-c', py, out]).toString());
  check(worst < 5, 'écart maximal avec la référence sur une page : ' + worst + ' % des pixels');
}

// Barre d'outils : le gras suit l'état du texte, les outils de tableau ne s'activent que dans un tableau.
if (await page.evaluate(() => document.querySelector('#tools button[title="Gras"]') !== null)) {
  const tool = (title) => page.locator(`#tools button[title="${title}"]`);
  // Clique dans le texte : si le clic tombe sur un dessin, on essaie ailleurs.
  for (const [x, y] of [[700, 500], [300, 272], [900, 300], [300, 700]]) {
    await page.mouse.click(x, y);
    await page.waitForTimeout(500);
    if (!await page.evaluate(() => window.retoucheOffice.shapeSelected)) break;
    await page.keyboard.press('Escape');
  }
  await page.keyboard.press('Control+End');
  await page.keyboard.type('gras', { delay: 30 });
  await page.keyboard.press('Shift+Home');   // sélectionne la ligne qu'on vient de taper
  await page.waitForTimeout(500);
  const boldBefore = await tool('Gras').evaluate((b) => b.classList.contains('on'));
  await tool('Gras').click();
  await page.waitForFunction((was) => document.querySelector('#tools button[title="Gras"]').classList.contains('on') !== was, boldBefore, { timeout: 5000 }).catch(() => {});
  check(await tool('Gras').evaluate((b) => b.classList.contains('on')) !== boldBefore, 'le bouton Gras reflète la mise en forme');
  // Annule le gras, puis le mot tapé.
  for (let i = 0; i < 2; i++) { if (await tool('Annuler').isEnabled()) await tool('Annuler').click(); await page.waitForTimeout(300); }
  await page.keyboard.press('Control+End');
  await tool('Insérer un tableau').click();
  await page.click('#popover .grid i:nth-child(11)');   // 3 colonnes × 2 lignes
  await page.waitForFunction(() => !document.querySelector('#tools button[title="Ajouter une ligne en dessous"]').disabled, null, { timeout: 5000 }).catch(() => {});
  check(await tool('Ajouter une ligne en dessous').isEnabled(), "après insertion d'un tableau, les outils de tableau sont actifs");
  await tool('Annuler').click();
  await page.waitForTimeout(800);
}

// Saisie de texte puis enregistrement.
const marker = 'RETOUCHE';
await page.mouse.click(700, 500);
await page.keyboard.press('Control+Home');
await page.keyboard.type(marker, { delay: 30 });
await page.waitForFunction(() => window.retoucheOffice.modified, null, { timeout: 15000 }).catch(() => {});
check(await page.evaluate(() => window.retoucheOffice.modified), 'la saisie au clavier marque le document comme modifié');
[download] = await Promise.all([page.waitForEvent('download'), page.click('#btn-save')]);
const saved = path.join(out, 'enregistre' + path.extname(docFile));
await download.saveAs(saved);
execFileSync('soffice', ['--headless', '--convert-to', 'pdf', '--outdir', out, saved], { stdio: 'ignore' });
const text = execFileSync('pdftotext', [saved.replace(/\.\w+$/, '.pdf'), '-']).toString();
check(text.includes(marker), 'LibreOffice de bureau relit le fichier enregistré avec le texte saisi');
check(!text.includes('ZZZ'), 'le bouton Annuler a bien retiré la saisie précédente');
check(!await page.evaluate(() => window.retoucheOffice.modified), "après enregistrement, plus de modification en attente");

console.log('captures et fichiers :', out);
await browser.close();
server.close();
console.log(failures ? failures + ' échec(s)' : 'Tout est bon.');
process.exit(failures ? 1 : 0);
