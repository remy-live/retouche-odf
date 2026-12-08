// Test de l'édition d'un dessin : dans un document Writer, on sélectionne un
// dessin, on l'ouvre dans Draw, on le modifie, puis on revient au document.
//   node test/draw.mjs
import { createRequire } from 'node:module';
import { spawn, execFileSync } from 'node:child_process';
import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
const { chromium } = createRequire(import.meta.url)('playwright');

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const port = 8100 + Math.floor(Math.random() * 800);
const server = spawn('node', [path.join(root, 'test/serve.mjs'), String(port)]);
await new Promise((r) => setTimeout(r, 800));
const out = await mkdtemp(path.join(tmpdir(), 'retouche-draw-'));
let failures = 0;
const check = (ok, label) => { console.log((ok ? '  ok   ' : '  ÉCHEC ') + label); if (!ok) failures++; };

const browser = await chromium.launch();
const context = await browser.newContext({ viewport: { width: 1400, height: 900 } });
// LibreOffice recopie aussi ce qu'il copie dans le presse-papiers du système.
await context.grantPermissions(['clipboard-read', 'clipboard-write']);
const page = await context.newPage();
page.on('pageerror', (e) => { console.log('  erreur page :', e.message); failures++; });

await page.goto('http://localhost:' + port + '/');
await page.click('.segmented label:has(input[value="simple"])');
await page.setInputFiles('#file-input', path.join(root, 'test/fixtures/dessin.odt'));
await page.waitForURL('**/office.html');
await page.waitForFunction(() => window.retoucheOffice?.ready, null, { timeout: 180000 });
await page.waitForTimeout(2500);

const exportPdf = async (name) => {
  const [download] = await Promise.all([page.waitForEvent('download'), page.click('#btn-pdf')]);
  const file = path.join(out, name + '.pdf');
  await download.saveAs(file);
  execFileSync('pdftoppm', ['-r', '60', '-f', '1', '-l', '1', '-png', '-singlefile', file, path.join(out, name)]);
  return path.join(out, name + '.png');
};
// Zone (en pixels) où deux images diffèrent, ou « None ».
const diff = (a, b) => execFileSync('python3', ['-c', `
import sys
from PIL import Image, ImageChops
d = ImageChops.difference(Image.open(sys.argv[1]).convert('L'), Image.open(sys.argv[2]).convert('L')).point(lambda v: 255 if v > 60 else 0)
print(d.getbbox())`, a, b]).toString().trim();

const before = await exportPdf('avant');
check(await page.isHidden('#btn-draw'), 'sans dessin sélectionné, le bouton « Modifier le dessin » est masqué');

// Le dessin (rectangle bleu et disque rouge groupés) se trouve vers le haut de la page.
const clickDrawing = async () => { await page.mouse.click(535, 483); await page.waitForFunction(() => window.retoucheOffice.shapeSelected, null, { timeout: 10000 }); };

// 1. Ouvrir dans Draw puis abandonner : rien ne change.
await clickDrawing();
check(await page.isVisible('#btn-draw'), 'un clic sur le dessin fait apparaître « Modifier le dessin »');
await page.click('#btn-draw');
await page.waitForFunction(() => window.retoucheOffice.drawing);
await page.waitForTimeout(2500);
await page.screenshot({ path: path.join(out, 'draw.png') });
await page.click('#btn-draw-cancel');
await page.waitForFunction(() => !window.retoucheOffice.drawing);
await page.waitForTimeout(1500);
check(diff(before, await exportPdf('abandon')) === 'None', 'abandonner laisse le document identique');

// 2. Ouvrir dans Draw, terminer sans rien toucher : le dessin revient exactement à sa place.
await clickDrawing();
await page.click('#btn-draw');
await page.waitForFunction(() => window.retoucheOffice.drawing);
await page.waitForTimeout(2000);
await page.click('#btn-draw-done');
await page.waitForFunction(() => !window.retoucheOffice.drawing);
await page.waitForTimeout(1500);
check(diff(before, await exportPdf('allerretour')) === 'None', 'un aller-retour sans modification redonne une page identique');

// 2 bis. Terminer en étant encore « entré » dans le groupe : tout le dessin doit revenir.
await clickDrawing();
await page.click('#btn-draw');
await page.waitForFunction(() => window.retoucheOffice.drawing);
await page.waitForTimeout(2000);
await page.mouse.click(620, 480);
await page.waitForTimeout(400);
await page.keyboard.press('F3');
await page.waitForTimeout(400);
await page.click('#btn-draw-done');
await page.waitForFunction(() => !window.retoucheOffice.drawing);
await page.waitForTimeout(1500);
check(diff(before, await exportPdf('dansgroupe')) === 'None', 'terminer depuis l’intérieur d’un groupe renvoie le dessin entier, identique');

// 3. Ouvrir dans Draw, supprimer un élément du groupe, terminer : la modification est dans le document.
await clickDrawing();
await page.click('#btn-draw');
await page.waitForFunction(() => window.retoucheOffice.drawing);
await page.waitForTimeout(2000);
await page.mouse.click(620, 480);      // sélectionne le groupe dans Draw
await page.waitForTimeout(400);
await page.keyboard.press('F3');       // entre dans le groupe
await page.waitForTimeout(400);
await page.keyboard.press('Tab');      // sélectionne un de ses éléments
await page.waitForTimeout(400);
await page.keyboard.press('Delete');
await page.waitForTimeout(500);
await page.screenshot({ path: path.join(out, 'draw-modifie.png') });
await page.click('#btn-draw-done');
await page.waitForFunction(() => !window.retoucheOffice.drawing);
await page.waitForTimeout(1500);
check(!await page.evaluate(() => document.getElementById('toast').classList.contains('error') && !document.getElementById('toast').hidden), 'aucun message d’erreur au retour du dessin : ' + await page.textContent('#toast'));
await page.screenshot({ path: path.join(out, 'retour.png') });
const changed = diff(before, await exportPdf('modifie'));
check(changed !== 'None', 'la modification faite dans Draw apparaît dans le document (zone ' + changed + ')');
check(await page.evaluate(() => window.retoucheOffice.modified), 'le document est marqué comme modifié');

// 4. Le fichier enregistré se rouvre dans LibreOffice de bureau, texte intact.
const [download] = await Promise.all([page.waitForEvent('download'), page.click('#btn-save')]);
const saved = path.join(out, 'dessin.odt');
await download.saveAs(saved);
execFileSync('soffice', ['--headless', '--convert-to', 'txt:Text (encoded):UTF8', '--outdir', out, saved], { stdio: 'ignore' });
const text = execFileSync('cat', [path.join(out, 'dessin.txt')]).toString();
check(text.includes('Figure à compléter.') && text.includes("Fin de l'exercice."), 'LibreOffice de bureau relit le fichier enregistré');

console.log('captures et fichiers :', out);
await browser.close();
server.kill();
console.log(failures ? failures + ' échec(s)' : 'Tout est bon.');
process.exit(failures ? 1 : 0);
