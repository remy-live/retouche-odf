// Tableur : la barre propose les outils de cellules ; mise en forme, formule, recherche, enregistrement.
const pause = (ms) => page.waitForTimeout(ms);
const titles = await page.locator('#tools > button:visible').evaluateAll((els) => els.map((e) => e.title));
check(['Alignement dans les cellules', 'Format des nombres', 'Lignes et colonnes', 'Somme'].every((t) => titles.includes(t)), 'barre du tableur : alignement, formats de nombre, lignes et colonnes, somme');
check(!titles.includes('Dessin') && !titles.some((t) => t.startsWith('Formule')), 'les outils propres au texte ne sont pas proposés');
// A1 en gras, centré.
await page.mouse.click(62, 131); await pause(500);
await page.click('#tools button[title^="Gras"]'); await pause(400);
await page.click('#tools button[title="Alignement dans les cellules"]'); await page.click('#popover button[title="Centré"]'); await pause(400);
// D2 : une formule, puis format à deux décimales.
await page.mouse.click(214, 148); await pause(400);
await page.keyboard.type('=(B2+C2)/2', { delay: 20 }); await page.keyboard.press('Enter'); await pause(500);
await page.keyboard.press('ArrowUp'); await pause(400);
await page.click('#tools button[title="Format des nombres"]'); await page.click('#popover button[title^="Nombre"]'); await pause(500);
// Recherche dans la feuille.
await page.keyboard.press('Control+f'); await pause(300);
await page.fill('#popover input[placeholder="Rechercher"]', 'Chloé');
await page.keyboard.press('Enter'); await pause(500);
check((await page.textContent('#popover .note')) !== 'Texte introuvable.', 'la recherche trouve une cellule');
await page.fill('#popover input[placeholder="Remplacer par"]', 'Clara');
await page.click('#popover button:text-is("Remplacer")'); await pause(500);
await page.keyboard.press('Escape'); await pause(300);
await shot('/tmp/retouche-tableur.png');
const xml = await saveXml();
check(/of:=\(\[\.B2\]\+\[\.C2\]\)\/2/.test(xml) && />13[.,]50</.test(xml), 'fichier enregistré : formule et format à deux décimales (13,50)');
check(/fo:font-weight="bold"/.test(xml) && /fo:text-align="center"/.test(xml), 'fichier enregistré : gras et centrage de la cellule A1');
check(/Clara/.test(xml) && !/Chloé/.test(xml), 'fichier enregistré : « Chloé » remplacé par « Clara »');
