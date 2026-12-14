// Formes : style par défaut en tirets, duplication (Ctrl+D), alignement, répartition, annulation.
const pause = (ms) => page.waitForTimeout(ms);
const state = () => call('shapeCount');
const draw = async (tool, x, y) => {
  await page.click('#tools button[title="Dessin"]');
  await page.click(`#popover button[title="${tool}"]`);
  await pause(600);
  await page.mouse.move(x, y); await page.mouse.down(); await page.mouse.move(x + 60, y + 40, { steps: 6 }); await page.mouse.up();
  await pause(1200);
};
// Style retenu avant tout tracé : tirets, 2 pt.
await page.click('#tools button[title^="Trait"]'); await page.click('#popover button[title="Tirets"]'); await pause(400);
await page.click('#tools button[title^="Trait"]'); await page.click('#popover button[title="Épais (2 pt)"]'); await pause(400);
await draw('Rectangle', 520, 330);
let now = await state();
check(now.n === 1 && now.titles.length === 1, 'un tracé = une seule étape dans l\'historique (' + now.titles.length + ')');
check(now.last.LineWidth === '71', 'épaisseur demandée (2 pt = 0,71 mm) respectée : ' + now.last.LineWidth);
check(now.last.LineDashName !== '', 'la forme est tracée directement en tirets');

// Dupliquer avec Ctrl+D, puis annuler.
await page.keyboard.press('Control+d'); await pause(1500);
now = await state();
check(now.n === 2, 'Ctrl+D duplique la forme sélectionnée');
await page.keyboard.press('Control+z'); await pause(1000);
now = await state();
check(now.n === 1, 'un seul Ctrl+Z retire la copie (' + now.titles.join(' | ') + ')');

// Après une duplication, le clavier agit toujours sur la copie : Suppr la retire.
await page.keyboard.press('Control+d'); await pause(1500);
await page.keyboard.press('Delete'); await pause(1000);
check((await state()).n === 1, 'Suppr retire la copie tout juste créée');

// Trois formes, puis répartition horizontale et alignement en haut.
await page.keyboard.press('Escape'); await pause(600);
await draw('Ellipse', 640, 380);
await page.keyboard.press('Escape'); await pause(600);
await draw('Losange', 900, 430);
await page.keyboard.press('Escape'); await pause(600);
await page.click('#tools button[title^="Sélectionner des formes"]'); await pause(500);
await page.mouse.move(440, 300); await page.mouse.down(); await page.mouse.move(1100, 560, { steps: 10 }); await page.mouse.up();
await pause(1000);
await page.click('#tools button[title^="Aligner et répartir"]');
await page.click('#popover button[title^="Répartir horizontalement"]'); await pause(1000);
let boxes = (await state()).all.map((item) => item.bound).sort((a, b) => a[0] - b[0]);
const gaps = [boxes[1][0] - boxes[0][0] - boxes[0][2], boxes[2][0] - boxes[1][0] - boxes[1][2]];
check(boxes.length === 3 && Math.abs(gaps[0] - gaps[1]) <= 3, 'répartition horizontale : écarts égaux (' + gaps.join(' et ') + ')');
await page.click('#tools button[title^="Aligner et répartir"]');
await page.click('#popover button[title="Aligner en haut"]'); await pause(1000);
boxes = (await state()).all.map((item) => item.bound);
const tops = boxes.map((b) => b[1]);
check(Math.max(...tops) - Math.min(...tops) <= 3, 'alignement en haut : même bord supérieur (' + tops.join(', ') + ')');
await shot('/tmp/retouche-formes.png');
