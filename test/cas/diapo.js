// Diaporama : navigation entre les pages, nouvelle page, forme colorée, enregistrement.
const pause = (ms) => page.waitForTimeout(ms);
const label = () => page.textContent('#tools span.label');
check(await label() === '1 / 2', 'le compteur indique la page affichée (' + await label() + ')');
await page.click('#tools button[title="Page suivante"]'); await pause(800);
check(await label() === '2 / 2', 'page suivante : ' + await label());
await page.click('#tools button[title="Diapositives et pages"]'); await page.click('#popover button[title="Nouvelle page"]'); await pause(1500);
check(await label() === '3 / 3', 'nouvelle page ajoutée et affichée : ' + await label());
// Une forme sur la nouvelle page, remplie en rouge.
await page.click('#tools button[title="Dessin"]'); await page.click('#popover button[title="Ellipse"]'); await pause(600);
await page.mouse.move(560, 300); await page.mouse.down(); await page.mouse.move(760, 420, { steps: 8 }); await page.mouse.up(); await pause(1200);
await page.click('#tools button[title="Remplissage de la forme"]'); await page.click('#popover .colors button:nth-child(3)'); await pause(1000);
await shot('/tmp/retouche-diapo.png');
const xml = await saveXml();
check((xml.match(/<draw:page /g) || []).length === 3, 'fichier enregistré : trois pages');
check(/<draw:ellipse/.test(xml) && /draw:fill-color="#c9211e"/.test(xml), 'fichier enregistré : ellipse rouge sur la nouvelle page');
