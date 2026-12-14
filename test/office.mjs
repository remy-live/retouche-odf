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
for (let i = 0; i < 3; i++) await page.click('#tools button[title^="Annuler"]');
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
if (await page.evaluate(() => document.querySelector('#tools button[title^="Gras"]') !== null)) {
  const tool = (title) => page.locator(`#tools button[title^="${title}"]`);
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
  await page.waitForFunction((was) => document.querySelector('#tools button[title^="Gras"]').classList.contains('on') !== was, boldBefore, { timeout: 5000 }).catch(() => {});
  check(await tool('Gras').evaluate((b) => b.classList.contains('on')) !== boldBefore, 'le bouton Gras reflète la mise en forme');
  // Annule le gras, puis le mot tapé.
  for (let i = 0; i < 2; i++) { if (await tool('Annuler').isEnabled()) await tool('Annuler').click(); await page.waitForTimeout(300); }
  await page.keyboard.press('Control+End');
  await tool('Tableau').click();
  check(await page.locator('#popover button[title="Ajouter une ligne en dessous"]').isDisabled(), 'hors tableau, les outils de ligne sont grisés');
  await page.click('#popover .grid i:nth-child(11)');   // 3 colonnes × 2 lignes
  await page.waitForTimeout(800);
  await tool('Tableau').click();
  await page.waitForFunction(() => !document.querySelector('#popover button[title="Ajouter une ligne en dessous"]').disabled, null, { timeout: 5000 }).catch(() => {});
  check(await page.locator('#popover button[title="Ajouter une ligne en dessous"]').isEnabled(), "après insertion d'un tableau, les outils de tableau sont actifs");
  await tool('Tableau').click();
  await tool('Annuler').click();
  await page.waitForTimeout(800);
}

// Saisie de texte puis enregistrement.
const marker = 'RETOUCHE';
await page.mouse.click(700, 500);
await page.waitForTimeout(600);   // sans cette pause, la touche qui suit le clic se perd parfois
await page.keyboard.press('Control+Home');
await page.waitForTimeout(300);
await page.keyboard.press('Control+Home');
await page.waitForTimeout(300);
await page.keyboard.type(marker, { delay: 30 });
await page.waitForFunction(() => window.retoucheOffice.modified, null, { timeout: 15000 }).catch(() => {});
check(await page.evaluate(() => window.retoucheOffice.modified), 'la saisie au clavier marque le document comme modifié');
// Police, taille, surlignage et fond depuis la barre épurée.
const styled = await page.evaluate(() => document.querySelector('#tools button.pick.font') !== null);
if (styled) {
  await page.keyboard.press('Shift+Home');
  await page.waitForTimeout(1200);
  // Les trois listes s'enchaînent sans attendre : aucune commande ne doit se perdre.
  const pick = async (kind, label) => { await page.click('#tools button.pick.' + kind); await page.click(`#popover .list button:text-is("${label}")`); };
  await pick('style', 'Titre 3');
  await pick('font', 'Liberation Serif');
  await pick('size', '20');
  await page.waitForTimeout(1200);
  await page.click('#tools button[title="Surlignage"]');
  await page.click('#popover .colors button:nth-child(1)');
  await page.waitForTimeout(1200);
  await page.click('#tools button[title^="Couleur de fond"]');
  await page.click('#popover .colors button:nth-child(8)');
  await page.waitForTimeout(1200);
  await page.click('#tools button[title="Alignement"]');
  await page.click('#popover button[title="Centrer"]');
  await page.waitForTimeout(800);
  const shown = await page.locator('#tools button.pick').allTextContents();
  check(shown.join('|') === 'Titre 3|Liberation Serif|20', 'les listes Style, Police et Taille reflètent le texte sélectionné (' + shown.join(', ') + ')');
  await page.screenshot({ path: path.join(out, 'barre.png') });
}
// Pointeur : trait vertical sur le texte, flèche sur la barre de défilement.
if (styled) {
  const pointer = async (x, y) => { await page.mouse.move(x, y); await page.waitForTimeout(200); return page.evaluate(() => getComputedStyle(document.getElementById('qtcanvas')).cursor); };
  check(await pointer(400, 345) === 'text' && await pointer(1392, 400) === 'default', 'pointeur de texte sur le document, flèche sur la barre de défilement');
}
// Raccourcis clavier quand le focus est resté sur la barre du haut (hors du document).
if (styled) {
  await page.keyboard.press('End');   // quitte la sélection : la frappe ne doit pas la remplacer
  await page.waitForTimeout(400);
  await page.keyboard.type('Q');
  await page.waitForTimeout(600);
  await page.focus('#btn-fonts');
  await page.keyboard.press('Control+z');
  await page.waitForFunction(() => window.retoucheOffice.toolState('Redo')?.enabled, null, { timeout: 5000 }).catch(() => {});
  check(await page.evaluate(() => window.retoucheOffice.toolState('Redo')?.enabled), 'Ctrl+Z fonctionne même quand le focus est sur la barre');
  await page.waitForTimeout(600);
}
// Dessin : une forme tracée fait apparaître les outils de style, qui s'appliquent à elle.
if (styled) {
  await page.click('#tools button[title="Dessin"]');
  await page.click('#popover button[title="Losange"]');
  await page.waitForTimeout(500);
  check(await page.evaluate(() => getComputedStyle(document.getElementById('qtcanvas')).cursor) === 'crosshair', 'outil de tracé choisi : curseur en croix');
  await page.mouse.move(500, 520); await page.mouse.down(); await page.mouse.move(650, 610, { steps: 8 }); await page.mouse.up();
  await page.waitForTimeout(1000);
  check(await page.evaluate(() => window.retoucheOffice.shapeSelected) && !await page.evaluate(() => window.retoucheOffice.toolState('SelectObject')?.on) && await page.isVisible('#tools button[title="Remplissage de la forme"]'), 'forme tracée : elle reste sélectionnée, et on est revenu en mode écriture');
  check(await page.evaluate(() => getComputedStyle(document.getElementById('qtcanvas')).cursor) === 'default', 'forme sélectionnée : pointeur flèche');
  await page.click('#tools button[title="Remplissage de la forme"]');
  await page.click('#popover .colors button:nth-child(3)');
  await page.waitForTimeout(1000);
  await page.click('#tools button[title^="Trait"]');
  await page.click('#popover button[title="Tirets"]');
  await page.waitForTimeout(1000);
  await page.screenshot({ path: path.join(out, 'dessin.png') });
  // Annuler défait le dernier changement de style, et lui seul.
  await page.click('#tools button[title^="Trait"]');
  await page.click('#popover button[title="Très épais (4 pt)"]');
  await page.waitForTimeout(1000);
  await page.click('#tools button[title^="Annuler"]');
  await page.waitForTimeout(1000);
  // Seconde forme, la première étant encore sélectionnée : l'aperçu du tracé a déjà la bonne couleur.
  const shapes = async () => (await page.evaluate(() => window.retoucheOffice.call('shapeCount'))).n;
  await page.click('#tools button[title="Dessin"]');
  await page.click('#popover button[title="Ellipse"]');
  await page.waitForTimeout(800);
  await page.mouse.move(800, 520); await page.mouse.down(); await page.mouse.move(950, 610, { steps: 8 });
  await page.waitForTimeout(600);
  const ghost = await page.screenshot({ clip: { x: 874, y: 564, width: 2, height: 2 } });
  await page.mouse.up();
  await page.waitForTimeout(1200);
  const settled = await page.screenshot({ clip: { x: 874, y: 564, width: 2, height: 2 } });
  await page.screenshot({ path: path.join(out, 'ellipse.png') });
  check(ghost.equals(settled) && (await shapes()) === 2, "seconde forme tracée ; l'aperçu pendant le tracé avait déjà sa couleur finale");
  // Tracer à la suite : trois traits sans rechoisir l'outil, puis Échap.
  await page.click('#tools button[title^="Tracer à la suite"]');
  await page.click('#tools button[title="Dessin"]');
  await page.click('#popover button[title="Ligne"]');
  await page.waitForTimeout(800);
  const start = await shapes();
  for (const y of [700, 730, 760]) {
    await page.mouse.move(500, y); await page.mouse.down(); await page.mouse.move(700, y, { steps: 6 }); await page.mouse.up();
    await page.waitForTimeout(1500);
  }
  check(await shapes() === start + 3 && await page.evaluate(() => document.body.classList.contains('arming')), 'tracer à la suite : trois traits de rang, l\'outil reste actif');
  await page.keyboard.press('Escape');
  await page.waitForTimeout(1000);
  check(!await page.evaluate(() => document.body.classList.contains('arming')), 'Échap arrête le tracé à la suite');
  await page.click('#tools button[title^="Tracer à la suite"]');
  await page.click('#tools button[title="Dessin"]');
  await page.click('#popover button[title="Zone de texte"]');
  await page.waitForTimeout(600);
  check(await page.evaluate(() => getComputedStyle(document.getElementById('qtcanvas')).cursor) === 'text', 'zone de texte : curseur de texte');
  await page.keyboard.press('Escape');
  await page.waitForTimeout(1000);
  // Mode sélection : un cadre tracé autour des traits les sélectionne ; Échap revient à l'écriture.
  await page.click('#tools button[title^="Sélectionner des formes"]');
  await page.waitForTimeout(800);
  check(await page.evaluate(() => getComputedStyle(document.getElementById('qtcanvas')).cursor) === 'default', 'mode sélection : curseur flèche');
  await page.mouse.move(470, 680); await page.mouse.down(); await page.mouse.move(730, 780, { steps: 8 }); await page.mouse.up();
  await page.waitForTimeout(1200);
  check(await page.evaluate(() => window.retoucheOffice.shapeSelected), 'mode sélection : un cadre sélectionne les formes');
  await page.keyboard.press('Escape');
  await page.waitForTimeout(1200);
  check(!await page.evaluate(() => document.body.classList.contains('selecting') || document.querySelector('#tools button[title^="Sélectionner des formes"]').classList.contains('on')), 'Échap : retour au mode écriture');
  const before = await shapes();
  await page.keyboard.press('Control+z');
  await page.waitForTimeout(1200);
  check(await shapes() === before - 1, 'un seul Ctrl+Z retire la dernière forme tracée');
}
[download] = await Promise.all([page.waitForEvent('download'), page.click('#btn-save')]);
const saved = path.join(out, 'enregistre' + path.extname(docFile));
await download.saveAs(saved);
execFileSync('soffice', ['--headless', '--convert-to', 'pdf', '--outdir', out, saved], { stdio: 'ignore' });
const text = execFileSync('pdftotext', [saved.replace(/\.\w+$/, '.pdf'), '-']).toString();
if (styled) check(/draw:stroke="dash"[^>]*draw:fill-color="#c9211e"/.test(execFileSync('unzip', ['-p', saved, 'content.xml']).toString()), 'fichier enregistré : losange rouge au contour en tirets');
if (styled) {
  // Le losange a reçu « très épais », puis Annuler : son style ne doit pas porter cette épaisseur (les formes suivantes, si).
  const reds = execFileSync('unzip', ['-p', saved, 'content.xml']).toString().match(/<style:graphic-properties[^>]*draw:stroke="dash"[^>]*draw:fill-color="#c9211e"[^>]*>/g) || [];
  check(reds.some((style) => !/svg:stroke-width="0\.0555in"/.test(style)) && reds.some((style) => /svg:stroke-width="0\.0555in"/.test(style)), 'Annuler a défait l\'épaisseur du losange ; les formes suivantes ont bien 4 pt');
}
if (styled) {
  const xml = execFileSync('unzip', ['-p', saved, 'content.xml']).toString();
  const autos = [...xml.matchAll(/<style:style [^>]*>.*?<\/style:style>/gs)].map((m) => m[0]);
  check(autos.some((a) => /font-name="Liberation Serif/.test(a) && /fo:font-size="20pt"/.test(a) && /fo:background-color="#ffff00"/.test(a)), 'fichier enregistré : police, taille et surlignage appliqués');
  check(autos.some((a) => /style:family="paragraph"/.test(a) && /fo:background-color="#a5d8ff"/.test(a) && /fo:text-align="center"/.test(a)), 'fichier enregistré : fond du paragraphe et centrage appliqués');
  check(/style:parent-style-name="Heading_20_3"/.test(xml), 'fichier enregistré : style de paragraphe « Titre 3 » appliqué');
}
check(text.includes(marker), 'LibreOffice de bureau relit le fichier enregistré avec le texte saisi');
check(!text.includes('ZZZ'), 'le bouton Annuler a bien retiré la saisie précédente');
check(!await page.evaluate(() => window.retoucheOffice.modified), "après enregistrement, plus de modification en attente");

console.log('captures et fichiers :', out);
await browser.close();
server.close();
console.log(failures ? failures + ' échec(s)' : 'Tout est bon.');
process.exit(failures ? 1 : 0);
