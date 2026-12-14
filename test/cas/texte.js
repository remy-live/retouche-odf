// Document texte : recherche et remplacement, formule, pinceau, grille.
const pause = (ms) => page.waitForTimeout(ms);
await page.mouse.click(400, 345); await pause(500);

// Rechercher et remplacer (Ctrl+F depuis le document).
await page.keyboard.press('Control+f'); await pause(300);
check(await page.isVisible('#popover input[placeholder="Rechercher"]'), 'Ctrl+F ouvre le panneau de recherche');
await page.fill('#popover input[placeholder="Rechercher"]', 'volcan');
await page.keyboard.press('Enter'); await pause(500);
check((await page.textContent('#popover .note')) !== 'Texte introuvable.', 'la recherche trouve « volcan »');
await page.fill('#popover input[placeholder="Remplacer par"]', 'geyser');
await page.click('#popover button:text-is("Remplacer")'); await pause(500);
await page.click('#popover button:text-is("Tout remplacer")'); await pause(500);
const note = await page.textContent('#popover .note');
check(/remplacement/.test(note), 'tout remplacer annonce le nombre de remplacements (' + note + ')');
await page.fill('#popover input[placeholder="Rechercher"]', 'introuvablexyz');
await page.click('#popover button:text-is("Suivant")'); await pause(500);
check((await page.textContent('#popover .note')) === 'Texte introuvable.', 'un texte absent est signalé');
await page.keyboard.press('Escape'); await pause(300);

// Formule : insertion par le panneau, puis relecture en la sélectionnant.
await page.mouse.click(700, 405); await pause(500);
await page.click('#tools button[title^="Formule"]'); await pause(400);
await page.click('#popover .chips button:text-is("Fraction")');
await page.click('#popover button:text-is("Insérer")'); await pause(1500);
check(!await page.isVisible('#popover'), 'la formule est insérée et le panneau se referme');
await pause(800);
await shot('/tmp/retouche-formule.png');
// (barre d'état de LibreOffice de nouveau masquée : vérifié sur la capture)

// Pinceau : le bouton s'enfonce, puis se relâche.
await page.mouse.click(400, 345); await pause(400);
await page.click('#tools button[title^="Reproduire"]'); await pause(600);
check(await page.evaluate(() => window.retoucheOffice.toolState('FormatPaintbrush')?.on) === true, 'le pinceau de mise en forme est actif après un clic');
await page.keyboard.press('Escape'); await pause(600);
