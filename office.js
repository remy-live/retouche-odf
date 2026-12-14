// Éditeur complet : le vrai LibreOffice (compilé en WebAssembly, projet
// ZetaOffice) tourne dans la page. Rendu et édition sont donc ceux de
// LibreOffice ; cette page s'occupe des polices, de l'ouverture et de
// l'enregistrement.

/* global JSZip */
import { ZetaHelperMain } from './vendor/zetajs/zetaHelper.js';
import * as store from './store.js';
import * as fonts from './fonts.js';
import * as drive from './drive.js';
import { renameDocument } from './rename.js';
import { ICONS } from './icons.js';

const $ = (id) => document.getElementById(id);
const FONT_DIR = '/instdir/share/fonts/truetype/';
const HYPH_PATH = '/instdir/share/dict/ooo/hyph_fr_FR.dic';
const MIME = {
  odt: 'application/vnd.oasis.opendocument.text',
  odg: 'application/vnd.oasis.opendocument.graphics',
  odp: 'application/vnd.oasis.opendocument.presentation',
  ods: 'application/vnd.oasis.opendocument.spreadsheet',
};

let pending = null;      // document reçu de la page d'accueil
let docPath = null;      // son emplacement dans le système de fichiers de LibreOffice
let savePath = null;     // fichier dans lequel LibreOffice écrit à chaque enregistrement
let helper = null;       // ZetaHelperMain une fois LibreOffice lancé
let modified = false;
let docKind = '';             // writer, draw, impress ou calc
let shapeSelected = false;  // un dessin est sélectionné dans le document
let drawing = false;        // un dessin est en cours d'édition dans Draw
let busy = false;
let fontsChanged = false;
let docFonts = [];
let backedUp = false;       // LibreOffice a écrit le document, mais il n'est pas (encore) enregistré à destination
let dirty = false;          // modifications faites depuis la dernière copie de secours
let startNote = '';         // message à afficher une fois le document ouvert
const revision = (info) => info.headRevisionId || info.modifiedTime || '';

// ---------- Messages ----------

let toastTimer;
function toast(message, isError = false) {
  const t = $('toast');
  t.textContent = message;
  t.classList.toggle('error', isError);
  t.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { t.hidden = true; }, isError ? 8000 : 3500);
}
const fail = (e) => { console.error(e); toast(e.message || String(e), true); };

/** action : '' (attente), 'continue' (« Ouvrir quand même »), 'connect' (connexion Google) ou 'home'. */
function splash(title, text = '', action = '') {
  if (action === true) action = 'continue';
  $('splash-title').textContent = title;
  $('splash-text').textContent = text;
  $('splash-actions').hidden = !action;
  $('btn-continue').hidden = action !== 'continue';
  $('btn-connect').hidden = action !== 'connect';
  $('btn-home').hidden = action !== 'connect' && action !== 'home';
  $('btn-retry').hidden = $('btn-peek').hidden = $('btn-quick').hidden = $('btn-local-fonts').hidden = true;
  $('splash-detail').textContent = '';
}

// Garde-fou : si le démarrage ou l'ouverture traîne, on le dit, on montre la dernière erreur
// et on propose de recharger ou de regarder LibreOffice (qui attend peut-être une réponse).
let lastError = '';
window.addEventListener('error', (ev) => { lastError = ev.message || String(ev.error || ''); });
window.addEventListener('unhandledrejection', (ev) => { lastError = String(ev.reason?.message || ev.reason || ''); });
let watchdog;
let lastProgress = 0;   // dernier moment où le téléchargement de LibreOffice a avancé
let loadStep = '';   // dernière étape connue du démarrage de LibreOffice
function watch(phase, seconds) {
  clearTimeout(watchdog);
  if (!phase) return;
  watchdog = setTimeout(() => {
    if (document.body.classList.contains('ready')) return;
    // Connexion lente : tant que le téléchargement avance, on patiente au lieu d'annoncer un blocage.
    if (phase === 'load' && Date.now() - lastProgress < 30000) return watch(phase, 30);
    $('splash-text').textContent = phase === 'load'
      ? 'Le chargement de LibreOffice est anormalement long. Vérifiez la connexion, puis rechargez la page.'
      : "L'ouverture est anormalement longue. LibreOffice attend peut-être une réponse : affichez-le pour voir, ou rechargez la page.";
    // Ce détail permet de savoir où le démarrage s'est arrêté : à recopier si le problème persiste.
    $('splash-detail').textContent = [
      loadStep && 'Étape atteinte : ' + loadStep,
      lastError && 'dernière erreur : ' + lastError,
      navigator.onLine === false && 'cet appareil semble hors connexion',
      'version ' + (window.RETOUCHE_VERSION || '?'),
    ].filter(Boolean).join(' · ');
    $('splash-actions').hidden = false;
    $('btn-continue').hidden = $('btn-connect').hidden = $('btn-home').hidden = true;
    $('btn-retry').hidden = false;
    $('btn-peek').hidden = phase === 'load';
  }, seconds * 1000);
}
$('btn-retry').addEventListener('click', () => { sessionStorage.setItem('handoff', '1'); location.reload(); });
$('btn-peek').addEventListener('click', () => { document.body.classList.add('peek'); refit(); });

// Plein écran : le document occupe tout l'écran (Échap pour en sortir).
$('btn-fullscreen').addEventListener('click', async () => {
  try { if (document.fullscreenElement) await document.exitFullscreen(); else await document.documentElement.requestFullscreen(); }
  catch (e) { fail(e); }
});
document.addEventListener('fullscreenchange', () => {
  document.body.classList.toggle('fullscreen', !!document.fullscreenElement);
  refit();
});

function updateState() {
  $('doc-state').textContent = !modified ? ''
    : '● modifications non enregistrées' + (pending?.unsaved && pending.savedAt ? ' · copie de secours à ' + new Date(pending.savedAt).toLocaleTimeString('fr-FR', { hour: '2-digit', minute: '2-digit' }) : '');
  $('btn-more').disabled = !helper || busy;
  $('btn-save').disabled = !helper || busy;
  $('btn-pdf').disabled = !helper || busy;
  $('full-ui').disabled = !helper;
  // La barre d'outils maison accompagne l'interface épurée ; LibreOffice et Draw ont les leurs.
  const toolsOn = !!helper && document.body.classList.contains('ready') && !drawing && !$('full-ui').checked;
  if (toolsOn !== document.body.classList.contains('tools-on')) {
    document.body.classList.toggle('tools-on', toolsOn);
    refit();
  }
  document.body.dataset.kind = docKind;
  $('btn-draw').hidden = !(helper && docKind === 'writer' && shapeSelected && !drawing);
  $('draw-tools').hidden = !drawing;
  document.body.classList.toggle('drawing', drawing);
  $('btn-save').querySelector('.label').textContent = pending?.source === 'drive' || (pending?.source === 'new' && pending.target?.kind === 'drive') ? 'Enregistrer dans Drive'
    : pending?.handle ? 'Enregistrer' : 'Télécharger';
}

// ---------- Dialogue avec le fil LibreOffice ----------

let nextId = 1;
const waiting = new Map();
function call(cmd, args = {}) {
  return new Promise((resolve, reject) => {
    const id = nextId++;
    waiting.set(id, { resolve, reject });
    helper.thrPort.postMessage({ id, cmd, ...args });
  });
}

function onThreadMessage(e, onReady) {
  const d = e.data;
  if (d.event === 'ready') onReady(d);
  else if (d.event === 'modified') {
    // Après une copie de secours, LibreOffice se croit « enregistré » : seul un vrai enregistrement efface l'état modifié.
    if (d.value) { modified = true; dirty = true; } else if (!backedUp) modified = false;
    updateState();
  }
  else if (d.event === 'selection') {
    shapeSelected = d.shape;
    $('tools').classList.toggle('shape', shapeSelected);
    document.body.classList.toggle('shape-on', shapeSelected);   // pointeur flèche tant qu'une forme est sélectionnée
    // La forme vient d'être tracée : elle reçoit le style courant.
    // LibreOffice signale plusieurs fois la même forme : on ne la traite qu'une fois.
    if (arming && shapeSelected && !settling) {
      settling = true;
      lastDrawn = Date.now();
      // La forme vient d'être tracée, déjà au style choisi (couleurs, épaisseur, tirets).
      const dashed = Promise.resolve();
      // Tracé à la suite : le même outil est repris aussitôt (sauf la zone de texte, où l'on tape).
      const done = () => { settling = false; lastDrawn = Date.now(); };
      if (repeatTool && lastTool && !TEXT_TOOLS.includes(lastTool)) dashed.then(() => call('armTool', { command: lastTool, props: {} })).catch(fail).finally(done);   // le style de l'outil est déjà réglé
      // Tracé unique : la forme reste sélectionnée, mais on revient en écriture.
      else { armDrawing(false); dashed.then(() => call('mode', { select: false })).catch(fail).finally(done); }
    }
    updateState();
  }
  else if (d.event === 'state') toolState(d);
  else if (d.id && waiting.has(d.id)) {
    const { resolve, reject } = waiting.get(d.id);
    waiting.delete(d.id);
    if (d.ok) resolve(d.result); else reject(new Error(d.error));
  }
}

// ---------- Polices ----------

const STATE_LABEL = {
  bundled: 'fournie avec LibreOffice',
  imported: 'disponible',
  equivalent: 'remplacée par ',
  missing: 'manquante',
};

async function renderFonts() {
  const imported = await fonts.listImported();
  const rows = fonts.status(docFonts, imported);
  $('doc-fonts').replaceChildren(...(rows.length ? rows.map((f) => {
    const li = document.createElement('li');
    li.className = f.state;
    const name = document.createElement('span');
    name.className = 'name';
    name.textContent = f.family;
    const state = document.createElement('span');
    state.className = 'state';
    state.textContent = STATE_LABEL[f.state] + (f.detail || '');
    li.append(name, state);
    return li;
  }) : [emptyRow('Aucune police détectée.')]));

  $('imported-fonts').replaceChildren(...(imported.length ? imported.map((f) => {
    const li = document.createElement('li');
    const name = document.createElement('span');
    name.className = 'name';
    name.textContent = f.family + ' – ' + f.style;
    const state = document.createElement('span');
    state.className = 'state';
    state.textContent = f.source === 'fontsource' ? 'téléchargée automatiquement' : f.source === 'drive' ? 'dossier de polices de votre Drive' : f.file;
    li.append(name, state);
    if (f.source !== 'drive') {
      const del = document.createElement('button');
      del.textContent = 'Retirer';
      del.addEventListener('click', async () => { await fonts.removeFont(f.id); markFontsChanged(); renderFonts(); });
      li.append(del);
    }
    return li;
  }) : [emptyRow('Aucune pour le moment.')]));
  return rows;
}

function emptyRow(text) {
  const li = document.createElement('li');
  li.className = 'none';
  li.textContent = text;
  return li;
}

function markFontsChanged() {
  fontsChanged = true;
  // Tant que LibreOffice n'est pas lancé, les polices seront simplement chargées au démarrage.
  $('fonts-note').hidden = !helper;
  $('btn-reload').hidden = !helper;
}

$('btn-fonts').addEventListener('click', async () => { await renderFonts(); $('fonts-dialog').showModal(); });
$('btn-fonts-close').addEventListener('click', () => $('fonts-dialog').close());
$('btn-import').addEventListener('click', () => $('font-input').click());
$('font-input').addEventListener('change', async (ev) => {
  try {
    const added = await fonts.importFiles(ev.target.files);
    if (added.length) {
      markFontsChanged();
      let where = '';
      // Connecté à Drive : la police y est aussi déposée, pour la retrouver sur tous vos appareils.
      if (drive.isConnected()) {
        try { await fonts.sendToDrive(drive, added); where = ' (aussi déposée' + (added.length > 1 ? 's' : '') + ' dans le dossier « ' + drive.FONT_FOLDER + ' » de votre Drive)'; }
        catch (e) { console.warn('Dépôt de la police dans Drive impossible :', e); }
      }
      toast(added.map((f) => f.family).join(', ') + ' : ajoutée' + (added.length > 1 ? 's' : '') + where + '.');
    }
  } catch (e) { fail(e); }
  ev.target.value = '';
  const rows = await renderFonts();
  if (!helper) describeMissing(rows);
});

/** Recharge l'éditeur pour appliquer de nouvelles polices, sans perdre le travail en cours. */
$('btn-reload').addEventListener('click', async () => {
  try {
    if (helper && modified) {
      await backup();
    }
    modified = false;
    sessionStorage.setItem('handoff', '1');
    location.reload();
  } catch (e) { fail(e); }
});

function describeMissing(rows) {
  const missing = rows.filter((f) => f.state === 'missing').map((f) => f.family);
  if (!missing.length) return start();
  const many = missing.length > 1;
  const local = fonts.canReadComputerFonts();
  splash(
    many ? 'Polices manquantes' : 'Police manquante',
    missing.join(', ') + (many
      ? " n'ont été trouvées ni dans votre Drive ni parmi les polices libres"
      : " n'a été trouvée ni dans votre Drive ni parmi les polices libres")
      + '. Le rendu différera de celui de votre ordinateur. '
      + (local
        ? (many ? 'Si elles sont installées' : 'Si elle est installée') + ' sur cet ordinateur, « Chercher sur cet ordinateur » ' + (many ? 'les' : 'la') + ' récupère (le navigateur demande une autorisation, une seule fois). Sinon, importez-' + (many ? 'les' : 'la')
        : 'Importez-' + (many ? 'les' : 'la'))
      + ' avec le bouton « Polices »' + (drive.isConnected() ? ' (rangement dans votre Drive pour tous vos appareils)' : '')
      + ', ou ouvrez le document tel quel.',
    'continue',
  );
  $('btn-local-fonts').hidden = !local;
}

/** Récupère sur l'ordinateur les polices manquantes, et les range dans Drive. Renvoie les familles trouvées. */
async function takeComputerFonts(families) {
  const added = await fonts.fetchFromComputer(families);
  if (added.length && drive.isConnected()) {
    try { await fonts.sendToDrive(drive, added); } catch (e) { console.warn('Dépôt des polices dans Drive impossible :', e); }
  }
  return [...new Set(added.map((f) => f.families.find((n) => families.some((w) => w.trim().toLowerCase() === n.trim().toLowerCase())) || f.family))];
}

$('btn-local-fonts').addEventListener('click', async () => {
  const missing = fonts.status(docFonts, await fonts.listImported()).filter((f) => f.state === 'missing').map((f) => f.family);
  try {
    const found = await takeComputerFonts(missing);
    const rows = fonts.status(docFonts, await fonts.listImported());
    if (found.length) {
      startNote = [startNote, (found.length > 1 ? 'polices récupérées' : 'police récupérée') + ' sur cet ordinateur : ' + found.join(', ')].filter(Boolean).join(' · ');
      return describeMissing(rows);
    }
    describeMissing(rows);
    $('splash-detail').textContent = "Rien trouvé : ces polices ne sont pas installées sur cet ordinateur (ou l'autorisation a été refusée).";
  } catch (e) {
    $('splash-detail').textContent = "Lecture des polices de l'ordinateur impossible : " + (e.message || e.name);
  }
});
$('btn-continue').addEventListener('click', () => start());

// ---------- Démarrage ----------

/** Lien direct (office.html?drive=…) : télécharge le document désigné, sauf s'il vient
 *  d'être transmis par l'accueil ou s'il porte un travail non enregistré. */
async function resolvePending() {
  const wanted = new URLSearchParams(location.search).get('drive');
  const handoff = sessionStorage.getItem('handoff') === '1';
  sessionStorage.removeItem('handoff');
  pending = await store.get('pending');
  if (!wanted) return;
  if (pending && pending.driveId === wanted && (handoff || pending.unsaved)) return;
  if (pending?.unsaved && !confirm('Un travail non enregistré existe pour « ' + pending.name + ' ». Ouvrir un autre document le supprimera. Continuer ?')) {
    location.replace('./');
    return new Promise(() => {});
  }
  pending = null;
  if (!drive.clientId()) {
    splash('Google Drive non configuré', "Ce lien ouvre un document de Google Drive : renseignez d'abord l'identifiant client Google dans les réglages de l'accueil.", 'home');
    return new Promise(() => {});
  }
  if (!drive.isConnected()) {
    splash('Connexion à Google Drive', 'Connectez-vous pour ouvrir ce document.', 'connect');
    return new Promise(() => {});
  }
  splash('Téléchargement depuis Google Drive…');
  const info = await drive.meta(wanted);
  const data = await drive.download(wanted);
  pending = { name: info.name, source: 'drive', driveId: wanted, rev: revision(info), parent: info.parents?.[0] || '', data, unsaved: false };
  await store.set('pending', pending);
}
// Un clic sur le nom du document permet de le renommer, là où il se trouve.
$('doc-name').addEventListener('click', async () => {
  if (!pending) return;
  try {
    const message = await renameDocument(pending);
    if (!message) return;
    $('doc-name').textContent = pending.name;
    document.title = pending.name + ' – Retouche ODF';
    await store.set('pending', pending);
    if (pending.source !== 'new') remember();
    toast(message);
  } catch (e) { fail(e); }
});
$('btn-quick').addEventListener('click', () => { sessionStorage.setItem('handoff', '1'); location.href = './?rapide=1'; });
$('btn-connect').addEventListener('click', () => drive.connectByRedirect(location.href));
$('btn-home').addEventListener('click', () => { location.href = './'; });

/** Inscrit le document dans l'historique de l'accueil. */
function remember() {
  const entry = pending.source === 'drive' ? { source: 'drive', id: pending.driveId, name: pending.name }
    : pending.handle ? { source: 'local', name: pending.name, handle: pending.handle } : null;
  if (entry) store.addHistory(entry).catch(() => {});
}

// ---------- Export PDF de tout un dossier ----------

let batch = null;   // { name, target, items } préparé par l'accueil

async function prepareBatch() {
  batch = await store.get('batch');
  if (!batch?.items?.length) {
    batch = null;
    splash('Aucun dossier à exporter', "Revenez à l'accueil, ouvrez un dossier et choisissez « Exporter le dossier en PDF ».", 'home');
    return;
  }
  document.body.classList.add('batch');
  $('doc-name').textContent = 'Export PDF · ' + batch.name;
  document.title = 'Export PDF – Retouche ODF';
  const count = batch.items.length;
  // 1. Lecture de tous les documents.
  for (const [rank, item] of batch.items.entries()) {
    splash('Lecture des documents…', (rank + 1) + ' / ' + count + ' : ' + item.name);
    try { item.data = item.source === 'drive' ? await drive.download(item.id) : await (await item.handle.getFile()).arrayBuffer(); }
    catch (e) {
      if (e.expired) { splash('Connexion à Google Drive', 'Votre session Google a expiré : reconnectez-vous, puis relancez l\'export depuis le dossier.', 'connect'); return; }
      item.error = e.message || String(e);
    }
  }
  // 2. Polices de l'ensemble : Drive, ordinateur (si déjà autorisé), polices libres.
  splash('Analyse des polices…');
  if (drive.isConnected()) { try { await fonts.syncFromDrive(drive); } catch (e) { console.warn('Polices de Drive indisponibles :', e); } }
  const families = new Map();
  for (const item of batch.items) {
    if (!item.data) continue;
    try { for (const font of await fonts.documentFonts(item.data)) families.set(font.family.trim().toLowerCase(), font); } catch { /* document illisible : signalé à l'export */ }
  }
  const missing = async () => fonts.status([...families.values()], await fonts.listImported()).filter((row) => row.state === 'missing').map((row) => row.family);
  let wanted = await missing();
  if (wanted.length && await fonts.computerFontsAllowed()) {
    splash('Recherche des polices sur cet ordinateur…');
    try { await takeComputerFonts(wanted); } catch (e) { console.warn("Polices de l'ordinateur indisponibles :", e); }
    wanted = await missing();
  }
  for (const family of wanted) {
    splash('Téléchargement de la police « ' + family + ' »…', 'Les polices libres sont téléchargées automatiquement.');
    try { await fonts.fetchFromFontsource(family); } catch (e) { console.warn(e); }
  }
  batch.missing = await missing();
  start();
}

async function runBatch(zHM) {
  helper = zHM;
  watch(null);
  const zip = new JSZip();
  const done = [], failed = [], zipped = [];
  const count = batch.items.length;
  window.FS.mkdirTree('/tmp/lot');
  for (const [rank, item] of batch.items.entries()) {
    splash('Export en PDF…', (rank + 1) + ' / ' + count + ' : ' + item.name);
    if (!item.data) { failed.push(item.name + ' (' + item.error + ')'); continue; }
    const ext = (/\.(\w+)$/.exec(item.name)?.[1] || 'odt').toLowerCase();
    const path = '/tmp/lot/document' + rank + '.' + ext, out = '/tmp/lot/document' + rank + '.pdf';
    const name = item.name.replace(/\.\w+$/, '') + '.pdf';
    try {
      window.FS.writeFile(path, new Uint8Array(item.data));
      item.data = null;   // mémoire rendue au fur et à mesure
      await call('convert', { path, out });
      const bytes = window.FS.readFile(out).slice();
      const blob = new Blob([bytes], { type: 'application/pdf' });
      // Le PDF va à côté du document ; si ce n'est pas possible, il rejoint une archive téléchargée à la fin.
      try {
        if (batch.target?.kind === 'drive') await drive.createOrReplace(name, batch.target.parent, blob);
        else if (batch.target?.kind === 'local') {
          const writable = await (await batch.target.dir.getFileHandle(name, { create: true })).createWritable();
          await writable.write(blob);
          await writable.close();
        } else throw new Error('pas de dossier de destination');
        done.push(name);
      } catch (e) {
        console.warn('Dépôt de « ' + name + ' » impossible :', e);
        zip.file(name, bytes);
        zipped.push(name);
      }
    } catch (e) { failed.push(item.name + ' (' + (e.message || e) + ')'); }
    for (const file of [path, out]) { try { window.FS.unlink(file); } catch { /* déjà absent */ } }
  }
  if (zipped.length) downloadBlob(await zip.generateAsync({ type: 'blob' }), batch.name + ' (PDF).zip');
  await store.remove('batch').catch(() => {});
  const total = done.length + zipped.length;
  const parts = [];
  if (done.length) parts.push(done.length + ' PDF ' + (done.length > 1 ? 'enregistrés' : 'enregistré') + ' dans « ' + batch.name + ' », à côté des documents.');
  if (zipped.length) parts.push(zipped.length + ' PDF ' + (zipped.length > 1 ? 'réunis' : 'placé') + ' dans une archive téléchargée (« ' + batch.name + ' (PDF).zip »).');
  if (failed.length) parts.push('Non exportés : ' + failed.join(' ; ') + '.');
  if (batch.missing.length) parts.push('Polices introuvables, remplacées dans les PDF : ' + batch.missing.join(', ') + '.');
  splash(total ? 'Export terminé : ' + total + ' PDF' : "Aucun PDF n'a pu être créé", parts.join(' '), 'home');
  window.retoucheBatch = { done, zipped, failed, missing: batch.missing };
}

async function prepare() {
  if (new URLSearchParams(location.search).has('lot')) return prepareBatch();
  try { await resolvePending(); }
  catch (e) {
    if (e.expired) { splash('Connexion à Google Drive', 'Votre session Google a expiré : reconnectez-vous pour ouvrir ce document.', 'connect'); return; }
    throw e;
  }
  if (!pending) {
    splash('Aucun document à ouvrir', "Revenez à l'accueil pour choisir un document.", 'home');
    return;
  }
  $('doc-name').textContent = pending.name;
  document.title = pending.name + ' – Retouche ODF';
  if (pending.source === 'drive') {
    // L'adresse de la page devient un lien direct vers ce document.
    history.replaceState(null, '', 'office.html?drive=' + encodeURIComponent(pending.driveId));
  }
  remember();
  modified = backedUp = !!pending.unsaved;
  updateState();

  const notes = [];
  // Polices rangées dans le dossier « Polices Retouche ODF » de Drive : disponibles sur tous les appareils.
  if (drive.isConnected()) {
    splash('Polices de votre Drive…');
    try {
      const n = await fonts.syncFromDrive(drive);
      if (n) notes.push(n + (n > 1 ? ' polices récupérées' : ' police récupérée') + ' dans votre Drive');
    } catch (e) { console.warn('Polices de Drive indisponibles :', e); }
  }
  splash('Analyse des polices…');
  try { docFonts = pending.data ? await fonts.documentFonts(pending.data) : []; } catch { docFonts = []; }
  let rows = fonts.status(docFonts, await fonts.listImported());
  // Autorisation déjà donnée : les polices de l'ordinateur sont prises sans rien demander.
  if (rows.some((r) => r.state === 'missing') && await fonts.computerFontsAllowed()) {
    splash('Recherche des polices sur cet ordinateur…');
    try {
      const found = await takeComputerFonts(rows.filter((r) => r.state === 'missing').map((r) => r.family));
      if (found.length) notes.push((found.length > 1 ? 'polices récupérées' : 'police récupérée') + ' sur cet ordinateur : ' + found.join(', '));
    } catch (e) { console.warn("Polices de l'ordinateur indisponibles :", e); }
    rows = fonts.status(docFonts, await fonts.listImported());
  }
  const fetched = [];
  for (const f of rows.filter((r) => r.state === 'missing')) {
    splash('Téléchargement de la police « ' + f.family + ' »…', 'Les polices libres sont téléchargées automatiquement.');
    if (await fonts.fetchFromFontsource(f.family)) fetched.push(f.family);
  }
  if (fetched.length) notes.push((fetched.length > 1 ? 'polices téléchargées : ' : 'police téléchargée : ') + fetched.join(', '));
  startNote = notes.join(' · ');
  rows = fonts.status(docFonts, await fonts.listImported());
  describeMissing(rows);
}

let started = false;
async function start() {
  if (started) return;
  started = true;
  if (!window.crossOriginIsolated) {
    // Typiquement : navigateur de téléphone (iPhone hors Safari, navigateur intégré à une application).
    const quick = pending?.data && /\.(odt|odg|odp|ott|otg|otp)$/i.test(pending.name);
    splash("L'éditeur complet ne peut pas démarrer ici",
      "Ce navigateur ne permet pas de faire tourner LibreOffice (c'est le cas de la plupart des navigateurs de téléphone). "
      + (quick ? 'Vous pouvez corriger le texte de ce document avec la correction rapide, ou ' : 'Vous pouvez ')
      + "ouvrir cette page sur un ordinateur (Chrome, Edge ou Firefox).", 'home');
    $('btn-quick').hidden = !quick;
    // Diagnostic, pour comprendre ce qui manque sur cet appareil.
    const sw = 'serviceWorker' in navigator;
    $('splash-detail').textContent = 'Diagnostic : service worker ' + (sw ? (navigator.serviceWorker.controller ? 'actif' : 'présent mais inactif') : 'absent')
      + ' · mémoire partagée ' + (typeof SharedArrayBuffer === 'undefined' ? 'indisponible' : 'disponible')
      + ' · ' + (navigator.userAgent.match(/(CriOS|FxiOS|EdgiOS|Version)\/[\d.]+/)?.[0] || 'navigateur inconnu')
      + ' · essai ' + (sessionStorage.getItem('coiRetry') ? 'refait' : 'unique')
      + ' · version ' + (window.RETOUCHE_VERSION || '?');
    return;
  }
  splash('Chargement de LibreOffice…', 'La première fois, environ 100 Mo sont téléchargés ; les fois suivantes, le démarrage prend quelques secondes.');
  watch('load', 150);
  try {
    // Fichiers à déposer dans LibreOffice avant son démarrage : polices et césure française.
    const files = [];
    for (const f of await fonts.listImported()) {
      files.push([FONT_DIR + f.id.replace(/[^\w.-]/g, '_') + (/\.(ttf|otf|ttc)$/i.test(f.id) ? '' : '.ttf'), new Uint8Array(f.data)]);
    }
    const hyph = await fetch('vendor/hyphen/hyph_fr.dic');
    if (hyph.ok) files.push([HYPH_PATH, new Uint8Array(await hyph.arrayBuffer())]);
    // Menus et boîtes de dialogue de LibreOffice en français (pack de langue officiel).
    try {
      const pack = await fetch('vendor/l10n/fr.zip');
      if (pack.ok) {
        const zip = await JSZip.loadAsync(await pack.arrayBuffer());
        for (const entry of Object.values(zip.files)) {
          if (!entry.dir) files.push(['/instdir/' + entry.name, await entry.async('uint8array')]);
        }
      }
    } catch (e) { console.warn('Pack de langue français indisponible :', e); }

    const zHM = new ZetaHelperMain('office_thread.js?v=' + (window.RETOUCHE_VERSION || ''), { threadJsType: 'module', wasmPkg: 'free' });
    // Progression affichée sous le message : on voit si le téléchargement avance ou s'il est bloqué.
    const began = Date.now();
    let step = 'démarrage';
    const progress = () => {
      if (helper || document.body.classList.contains('ready') || !$('splash-actions').hidden) return clearInterval(ticker);
      loadStep = step + ' (' + Math.round((Date.now() - began) / 1000) + ' s)';
      $('splash-detail').textContent = step + ' · ' + Math.round((Date.now() - began) / 1000) + ' s';
    };
    const ticker = setInterval(progress, 1000);
    zHM.Module.setStatus = (text) => {
      lastProgress = Date.now();
      const m = /\((\d+)\/(\d+)\)/.exec(text || '');
      step = m ? 'téléchargement ' + Math.round(100 * m[1] / m[2]) + ' % (' + Math.round(m[2] / 1048576) + ' Mo)'
        : text ? 'préparation' : 'lancement de LibreOffice';
      progress();
    };
    zHM.Module.onAbort = (what) => showFatal(new Error('LibreOffice s\'est arrêté : ' + what));
    zHM.Module.preRun = [() => {
      for (const [path, data] of files) {
        window.FS.mkdirTree(path.slice(0, path.lastIndexOf('/')));
        window.FS.writeFile(path, data);
      }
    }];
    zHM.start(() => {
      zHM.thrPort.onmessage = (e) => onThreadMessage(e, () => (batch ? runBatch(zHM) : openDocument(zHM)).catch(showFatal));
    });
  } catch (e) { showFatal(e); }
}

function showFatal(e) {
  console.error(e);
  watch(null);
  document.body.classList.remove('ready');
  splash("Impossible d'ouvrir le document", e.message || String(e));
}

async function openDocument(zHM) {
  helper = zHM;
  splash('Ouverture du document…');
  watch('open', 60);
  const ext = (/\.(\w+)$/.exec(pending.name)?.[1] || 'odt').toLowerCase();
  docPath = '/tmp/document.' + ext;
  savePath = '/tmp/enregistre.' + ext;
  if (pending.data) {
    window.FS.writeFile(docPath, new Uint8Array(pending.data));
    docKind = (await call('load', { path: docPath })).kind;
  } else {
    // Nouveau document vide.
    docKind = (await call('load', { factory: { odt: 'swriter', odg: 'sdraw', ods: 'scalc', odp: 'simpress' }[ext] || 'swriter' })).kind;
  }
  await call('ui', { full: $('full-ui').checked });
  await buildTools();
  watch(null);
  document.body.classList.remove('peek');
  document.body.classList.add('ready');
  fontsChanged = false;
  updateState();
  refit();
  if (startNote) toast(startNote[0].toUpperCase() + startNote.slice(1) + '.');
}

const readDoc = () => window.FS.readFile(savePath).slice().buffer;

// ---------- Interface épurée / complète ----------

// Fait correspondre la fenêtre de LibreOffice à la taille de la zone d'affichage.
// La barre d'outils passe sur deux lignes quand la fenêtre est étroite : le document se place juste dessous.
new ResizeObserver(() => {
  const height = $('tools').offsetHeight;
  if (!height) { document.body.style.removeProperty('--tools'); return; }
  if (document.body.style.getPropertyValue('--tools') === height + 'px') return;
  document.body.style.setProperty('--tools', height + 'px');
  window.dispatchEvent(new Event('resize'));
}).observe($('tools'));

function refit() {
  window.dispatchEvent(new Event('resize'));
  setTimeout(() => window.dispatchEvent(new Event('resize')), 500);
  $('qtcanvas').focus();
}

// Icône + libellé pour les boutons de la barre du haut.
for (const el of document.querySelectorAll('[data-icon]')) {
  const label = el.textContent.trim();
  el.innerHTML = ICONS[el.dataset.icon] + (label ? '<span class="label"></span>' : '');
  if (label) el.querySelector('.label').textContent = label;
}

$('full-ui').checked = localStorage.getItem('officeFullUi') === '1';
$('full-ui').addEventListener('change', async () => {
  localStorage.setItem('officeFullUi', $('full-ui').checked ? '1' : '0');
  try { await call('ui', { full: $('full-ui').checked }); } catch (e) { fail(e); }
  updateState();
  refit();
});

// LibreOffice ne change pas la forme du pointeur dans le navigateur : la page s'en charge (voir office.css).
// Sur la barre de défilement, à droite, on garde la flèche.
$('qtcanvas').addEventListener('pointermove', (ev) => {
  const box = ev.currentTarget.getBoundingClientRect();
  document.body.classList.toggle('on-edge', ev.clientX > box.right - 18);
});

// Tracé abandonné (simple clic sans glisser) : le curseur en croix ne doit pas rester.
$('qtcanvas').addEventListener('pointerup', () => {
  if (arming) setTimeout(() => { if (Date.now() - lastDrawn > 2500) armDrawing(false); }, 1200);
});

// Dans Draw aussi, on peut annuler et rétablir.
for (const [id, command] of [['btn-draw-undo', 'Undo'], ['btn-draw-redo', 'Redo']]) {
  $(id).addEventListener('pointerdown', (ev) => ev.preventDefault());
  $(id).addEventListener('click', () => run(command));
}

// Raccourcis clavier. Quand le document a le focus, LibreOffice les traite lui-même ; quand le focus
// est resté sur nos barres, on les lui transmet. Ctrl+S enregistre toujours à destination (Drive, fichier).
const SHORTCUTS = { z: 'Undo', y: 'Redo', b: 'Bold', i: 'Italic', u: 'Underline', a: 'SelectAll' };
document.addEventListener('keydown', (ev) => {
  if (!helper || !document.body.classList.contains('ready') || document.querySelector('dialog[open]')) return;
  const mod = ev.ctrlKey || ev.metaKey;
  const key = ev.key.toLowerCase();
  if (mod && key === 's') {
    ev.preventDefault();
    ev.stopPropagation();
    if (!drawing && !$('btn-save').disabled) $('btn-save').click();
    return;
  }
  // Rechercher et dupliquer : ces raccourcis sont les nôtres, même quand le document a le focus.
  if (mod && !drawing && (key === 'f' || key === 'h') && searchButton && !searchButton.hidden) {
    ev.preventDefault();
    ev.stopPropagation();
    if (!popoverOpen('search')) openSearch(searchButton);
    else $('popover').querySelector('input').focus();
    return;
  }
  if (mod && key === 'd' && !drawing && docKind === 'writer' && shapeSelected) {
    ev.preventDefault();
    ev.stopPropagation();
    act('duplicate');
    return;
  }
  // Annuler et rétablir passent toujours par la commande : la touche seule restait parfois sans effet
  // juste après une action lancée depuis nos barres (duplication, répartition…).
  if (mod && !ev.altKey && (key === 'z' || key === 'y') && !ev.target.closest?.('input, select, textarea')) {
    ev.preventDefault();
    ev.stopPropagation();
    run(key === 'y' || ev.shiftKey ? 'Redo' : 'Undo');
    return;
  }
  if (ev.target === $('qtcanvas') || ev.target.closest?.('input, select, textarea')) return;
  const command = mod ? (key === 'z' && ev.shiftKey ? 'Redo' : SHORTCUTS[key]) : (key === 'delete' ? 'Delete' : null);
  if (command) { ev.preventDefault(); run(command); }
  else if (!mod && !ev.altKey && key !== 'tab' && key !== 'enter' && key !== ' ') $('qtcanvas').focus();   // la frappe retourne au document
}, true);

// Échap (désélectionner, abandonner un tracé) fait aussi sortir LibreOffice de son mode plein cadre :
// une barre de titre apparaît et la page se décale. On rétablit l'affichage aussitôt.
document.addEventListener('keyup', (ev) => {
  if (ev.key !== 'Escape' || !helper) return;
  if (!$('popover').hidden) closePopover();
  armDrawing(false);
  if (!drawing) setTimeout(() => setSelect(false), 250);   // Échap ramène toujours à l'écriture
  setTimeout(() => call('refull').then(refit).catch(() => {}), 150);
}, true);

// ---------- Barre d'outils de l'interface épurée ----------

// Chaque outil envoie une commande LibreOffice (« .uno:… »). Les outils qui vont ensemble
// (alignement, tableau, formes) sont regroupés sous un seul bouton qui ouvre un petit panneau.
const W = ['writer'], C = ['calc'], DI = ['draw', 'impress'], WDI = ['writer', 'draw', 'impress'], WC = ['writer', 'calc'];
const ALIGN_TEXT = { group: 'align', icon: 'left', title: 'Alignement', reflect: true, tools: [
  { command: 'LeftPara', icon: 'left', title: 'Aligner à gauche' },
  { command: 'CenterPara', icon: 'center', title: 'Centrer' },
  { command: 'RightPara', icon: 'right', title: 'Aligner à droite' },
  { command: 'JustifyPara', icon: 'justify', title: 'Justifier' },
] };
// kinds : types de documents où le groupe (ou l'outil) a un sens ; absent : partout.
const TOOL_GROUPS = [
  { tools: [
    { command: 'Undo', icon: 'undo', title: 'Annuler (Ctrl+Z)' },
    { command: 'Redo', icon: 'redo', title: 'Rétablir (Ctrl+Y)' },
    { command: 'FormatPaintbrush', icon: 'brush', title: 'Reproduire la mise en forme : cliquer ici, puis sur le texte ou la forme à mettre en forme' },
  ] },
  { tools: [
    { pick: 'style', command: 'StyleApply', title: 'Style de paragraphe', kinds: W },
    { pick: 'font', command: 'CharFontName', title: 'Police' },
    { pick: 'size', command: 'FontHeight', title: 'Taille du texte' },
  ] },
  { tools: [
    { command: 'Bold', icon: 'bold', title: 'Gras (Ctrl+B)' },
    { command: 'Italic', icon: 'italic', title: 'Italique (Ctrl+I)' },
    { command: 'Underline', icon: 'underline', title: 'Souligné (Ctrl+U)' },
    { colors: 'Color', icon: 'color', title: 'Couleur du texte', swatch: '--swatch' },
    { colors: 'CharBackColor', icon: 'highlight', title: 'Surlignage', swatch: '--swatch-highlight', none: 'Aucun surlignage', kinds: W },
    { colors: 'BackgroundColor', icon: 'fill', title: 'Couleur de fond (paragraphe ou cellules)', swatch: '--swatch-fill', none: 'Aucun fond', kinds: WC },
  ] },
  { kinds: W, when: 'text', tools: [
    ALIGN_TEXT,
    { command: 'DefaultBullet', icon: 'bullets', title: 'Liste à puces' },
    { command: 'DefaultNumbering', icon: 'numbers', title: 'Liste numérotée' },
  ] },
  { kinds: DI, tools: [
    ALIGN_TEXT,
    { command: 'DefaultBullet', icon: 'bullets', title: 'Liste à puces' },
    { command: 'DefaultNumbering', icon: 'numbers', title: 'Liste numérotée' },
  ] },
  // Tableur : alignement des cellules, formats de nombre, lignes et colonnes, tri, somme.
  { kinds: C, tools: [
    { group: 'cellAlign', icon: 'left', title: 'Alignement dans les cellules', tools: [
      { command: 'CommonAlignLeft', icon: 'left', title: 'À gauche' },
      { command: 'CommonAlignHorizontalCenter', icon: 'center', title: 'Centré' },
      { command: 'CommonAlignRight', icon: 'right', title: 'À droite' },
      { command: 'CommonAlignJustified', icon: 'justify', title: 'Justifié' },
      { rule: true },
      { command: 'CommonAlignTop', icon: 'cellTop', title: 'En haut' },
      { command: 'CommonAlignVerticalCenter', icon: 'cellMiddle', title: 'Au milieu' },
      { command: 'CommonAlignBottom', icon: 'cellBottom', title: 'En bas' },
    ] },
    { command: 'WrapText', icon: 'wrapText', title: 'Renvoyer le texte à la ligne dans la cellule' },
    { command: 'ToggleMergeCells', icon: 'merge', title: 'Fusionner les cellules (ou les séparer)' },
  ] },
  { kinds: C, tools: [
    { group: 'number', icon: 'number', title: 'Format des nombres', tools: [
      { command: 'NumberFormatStandard', icon: 'number', title: 'Standard' },
      { command: 'NumberFormatDecimal', icon: 'number', title: 'Nombre (deux décimales)' },
      { command: 'NumberFormatPercent', icon: 'number', title: 'Pourcentage' },
      { command: 'NumberFormatCurrency', icon: 'number', title: 'Monétaire' },
      { command: 'NumberFormatDate', icon: 'number', title: 'Date' },
      { rule: true },
      { command: 'NumberFormatIncDecimals', icon: 'plus', title: 'Une décimale de plus' },
      { command: 'NumberFormatDecDecimals', icon: 'close', title: 'Une décimale de moins' },
    ] },
    { group: 'cells', icon: 'table', title: 'Lignes et colonnes', tools: [
      { command: 'InsertRowsBefore', icon: 'rowAddUp', title: 'Insérer une ligne au-dessus' },
      { command: 'InsertRowsAfter', icon: 'rowAdd', title: 'Insérer une ligne en dessous' },
      { command: 'InsertColumnsBefore', icon: 'colAddLeft', title: 'Insérer une colonne à gauche' },
      { command: 'InsertColumnsAfter', icon: 'colAdd', title: 'Insérer une colonne à droite' },
      { rule: true },
      { command: 'DeleteRows', icon: 'rowDelete', title: 'Supprimer les lignes' },
      { command: 'DeleteColumns', icon: 'colDelete', title: 'Supprimer les colonnes' },
    ] },
    { command: 'SortAscending', icon: 'sortAsc', title: 'Trier dans l\'ordre croissant' },
    { command: 'SortDescending', icon: 'sortDesc', title: 'Trier dans l\'ordre décroissant' },
    { command: 'AutoSum', icon: 'sum', title: 'Somme' },
  ] },
  { kinds: W, when: 'text', tools: [
    { group: 'table', icon: 'table', title: 'Tableau', grid: true, tools: [
      { command: 'InsertRowsAfter', icon: 'rowAdd', title: 'Ajouter une ligne en dessous' },
      { command: 'InsertColumnsAfter', icon: 'colAdd', title: 'Ajouter une colonne à droite' },
      { command: 'DeleteRows', icon: 'rowDelete', title: 'Supprimer la ligne' },
      { command: 'DeleteColumns', icon: 'colDelete', title: 'Supprimer la colonne' },
      { command: 'MergeCells', icon: 'merge', title: 'Fusionner les cellules sélectionnées' },
    ] },
    { command: 'InsertPagebreak', icon: 'pagebreak', title: 'Saut de page' },
    { panel: 'formula', icon: 'formula', title: 'Formule mathématique (insérer, ou modifier celle qui est sélectionnée)' },
  ] },
  { kinds: WC, tools: [
    { panel: 'search', icon: 'search', title: 'Rechercher et remplacer (Ctrl+F)' },
  ] },
  { kinds: WDI, tools: [
    { toggle: 'select', icon: 'pointer', title: 'Sélectionner des formes : cliquer dessus ou les encadrer (Échap pour revenir à l\'écriture)', kinds: W },
    { group: 'shapes', icon: 'shapes', title: 'Dessin', tiles: true, tools: [
      { command: 'Line', icon: 'line', title: 'Ligne' },
      { command: 'LineArrowEnd', icon: 'arrowLine', title: 'Flèche' },
      { command: 'LineArrows', icon: 'arrowBoth', title: 'Double flèche' },
      { command: 'Polygon_Unfilled', icon: 'polyline', title: 'Ligne brisée (double-clic pour finir)' },
      { command: 'Bezier_Unfilled', icon: 'curve', title: 'Courbe (double-clic pour finir)' },
      { command: 'Freeline_Unfilled', icon: 'freehand', title: 'Tracé à main levée' },
      { command: 'Rect', icon: 'rect', title: 'Rectangle' },
      { command: 'BasicShapes.round-rectangle', icon: 'roundRect', title: 'Rectangle arrondi' },
      { command: 'BasicShapes.quadrat', icon: 'square', title: 'Carré' },
      { command: 'Ellipse', icon: 'ellipse', title: 'Ellipse' },
      { command: 'BasicShapes.circle', icon: 'circle', title: 'Cercle' },
      { command: 'Arc', icon: 'arc', title: 'Arc de cercle' },
      { command: 'Pie', icon: 'pie', title: 'Secteur' },
      { command: 'BasicShapes.isosceles-triangle', icon: 'triangle', title: 'Triangle isocèle' },
      { command: 'BasicShapes.right-triangle', icon: 'rightTriangle', title: 'Triangle rectangle' },
      { command: 'BasicShapes.diamond', icon: 'diamond', title: 'Losange' },
      { command: 'BasicShapes.parallelogram', icon: 'parallelogram', title: 'Parallélogramme' },
      { command: 'BasicShapes.trapezoid', icon: 'trapezoid', title: 'Trapèze' },
      { command: 'BasicShapes.pentagon', icon: 'pentagon', title: 'Pentagone' },
      { command: 'BasicShapes.hexagon', icon: 'hexagon', title: 'Hexagone' },
      { command: 'BasicShapes.octagon', icon: 'octagon', title: 'Octogone' },
      { command: 'BasicShapes.cube', icon: 'cube', title: 'Pavé droit' },
      { command: 'BasicShapes.can', icon: 'cylinder', title: 'Cylindre' },
      { command: 'BasicShapes.cross', icon: 'cross', title: 'Croix' },
      { command: 'StarShapes.star5', icon: 'star5', title: 'Étoile' },
      { command: 'ArrowShapes.right-arrow', icon: 'blockArrow', title: 'Flèche pleine' },
      { command: 'ArrowShapes.left-right-arrow', icon: 'blockArrowBoth', title: 'Double flèche pleine' },
      { command: 'SymbolShapes.brace-pair', icon: 'braces', title: 'Accolades' },
      { command: 'CalloutShapes.rectangular-callout', icon: 'callout', title: 'Bulle' },
      { command: 'CalloutShapes.cloud-callout', icon: 'cloudCallout', title: 'Bulle de pensée' },
      { command: 'DrawText', icon: 'textbox', title: 'Zone de texte', kinds: W },
      { command: 'Text', icon: 'textbox', title: 'Zone de texte', kinds: DI },
    ] },
    { toggle: 'repeat', icon: 'repeat', title: 'Tracer à la suite : garder le même outil (Échap pour arrêter)' },
  ] },
  // Style du dessin : appliqué à la forme sélectionnée, sinon retenu pour les prochains tracés.
  { kinds: WDI, when: 'shape', tools: [
    { colors: 'FillColor', shape: true, icon: 'fill', title: 'Remplissage de la forme', swatch: '--swatch-fill', none: 'Aucun remplissage' },
    { colors: 'LineColor', shape: true, icon: 'stroke', title: 'Couleur du contour', swatch: '--swatch-stroke', none: 'Aucun contour' },
    { group: 'stroke', icon: 'strokeWidth', title: 'Trait : épaisseur, pointillés, flèches', tools: [
      { props: { LineWidth: 18 }, icon: 'w1', title: 'Fin (0,5 pt)' },
      { props: { LineWidth: 35 }, icon: 'w2', title: 'Normal (1 pt)' },
      { props: { LineWidth: 71 }, icon: 'w3', title: 'Épais (2 pt)' },
      { props: { LineWidth: 141 }, icon: 'w4', title: 'Très épais (4 pt)' },
      { rule: true },
      { props: { LineStyle: 'SOLID' }, icon: 'w2', title: 'Trait continu' },
      { props: { LineStyle: 'DASH', LineDash: 'dash' }, icon: 'dash', title: 'Tirets' },
      { props: { LineStyle: 'DASH', LineDash: 'dot' }, icon: 'dots', title: 'Pointillés' },
      { rule: true },
      { props: { LineStartName: '', LineEndName: '' }, icon: 'line', title: 'Sans flèche' },
      { props: { LineStartName: '', LineEndName: 'Arrow' }, icon: 'arrowLine', title: 'Flèche à la fin' },
      { props: { LineStartName: 'Arrow', LineEndName: 'Arrow' }, icon: 'arrowBoth', title: 'Flèche aux deux bouts' },
    ] },
    { group: 'objAlign', icon: 'objAlign', title: 'Aligner et répartir les formes', tools: [
      { command: 'ObjectAlignLeft', icon: 'objLeft', title: 'Aligner à gauche' },
      { command: 'AlignCenter', icon: 'objCenter', title: 'Centrer horizontalement' },
      { command: 'ObjectAlignRight', icon: 'objRight', title: 'Aligner à droite' },
      { command: 'AlignUp', icon: 'objTop', title: 'Aligner en haut' },
      { command: 'AlignMiddle', icon: 'objMiddle', title: 'Centrer verticalement' },
      { command: 'AlignDown', icon: 'objBottom', title: 'Aligner en bas' },
      { rule: true },
      { action: 'distributeX', icon: 'spreadH', title: 'Répartir horizontalement (3 formes ou plus)' },
      { action: 'distributeY', icon: 'spreadV', title: 'Répartir verticalement (3 formes ou plus)' },
      { rule: true },
      { command: 'GridVisible', icon: 'gridShow', title: 'Afficher la grille' },
      { command: 'GridUse', icon: 'gridSnap', title: 'Aimanter à la grille' },
    ] },
    { group: 'arrange', icon: 'layers', title: 'Disposition', tools: [
      { action: 'duplicate', icon: 'duplicate', title: 'Dupliquer (Ctrl+D)', kinds: W },
      { rule: true, kinds: W },
      { command: 'BringToFront', icon: 'toFront', title: 'Mettre au premier plan' },
      { command: 'ObjectForwardOne', icon: 'forwardOne', title: "Avancer d'un cran", kinds: W },
      { command: 'ObjectBackOne', icon: 'backOne', title: "Reculer d'un cran", kinds: W },
      { command: 'Forward', icon: 'forwardOne', title: "Avancer d'un cran", kinds: DI },
      { command: 'Backward', icon: 'backOne', title: "Reculer d'un cran", kinds: DI },
      { command: 'SendToBack', icon: 'toBack', title: "Mettre à l'arrière-plan" },
      { rule: true },
      { command: 'FormatGroup', icon: 'group', title: 'Grouper les formes sélectionnées' },
      { command: 'FormatUngroup', icon: 'ungroup', title: 'Dissocier le groupe' },
      { rule: true },
      { command: 'FlipHorizontal', icon: 'flipH', title: 'Retourner horizontalement', kinds: W },
      { command: 'FlipVertical', icon: 'flipV', title: 'Retourner verticalement', kinds: W },
      { command: 'MirrorHorz', icon: 'flipH', title: 'Retourner horizontalement', kinds: DI },
      { command: 'MirrorVert', icon: 'flipV', title: 'Retourner verticalement', kinds: DI },
      { command: 'ToggleObjectRotateMode', icon: 'rotate', title: 'Pivoter (poignées de rotation)' },
    ] },
    { group: 'wrap', icon: 'wrap', title: 'Habillage par le texte', kinds: W, tools: [
      { command: 'WrapOff', icon: 'wrapNone', title: 'Texte au-dessus et en dessous' },
      { command: 'WrapOn', icon: 'wrap', title: 'Texte autour de la forme' },
      { command: 'WrapThrough', icon: 'wrapThrough', title: 'Forme par-dessus le texte' },
    ] },
    { command: 'Delete', icon: 'trash', title: 'Supprimer la forme' },
  ] },
  // Diapositives (ou pages d'un dessin).
  { kinds: DI, tools: [
    { action: 'slidePrev', icon: 'prev', title: 'Page précédente' },
    { label: 'slide', title: 'Page affichée' },
    { action: 'slideNext', icon: 'next', title: 'Page suivante' },
    { group: 'slides', icon: 'slides2', title: 'Diapositives et pages', tools: [
      { command: 'InsertPage', icon: 'slideAdd', title: 'Nouvelle page' },
      { command: 'DuplicatePage', icon: 'duplicate', title: 'Dupliquer la page' },
      { command: 'DeletePage', icon: 'slideDelete', title: 'Supprimer la page' },
    ] },
  ] },
  { tools: [
    { command: 'ZoomMinus', icon: 'zoomOut', title: "Réduire l'affichage" },
    { command: 'ZoomPlus', icon: 'zoomIn', title: "Agrandir l'affichage" },
    { command: 'ZoomPageWidth', icon: 'fitWidth', title: 'Ajuster à la largeur de la page', kinds: W },
    { command: 'ZoomPage', icon: 'fitWidth', title: 'Afficher la page entière', kinds: DI },
  ] },
];
const fits = (item) => !item.kinds || item.kinds.includes(docKind);

const COLORS = ['#000000', '#555555', '#c9211e', '#e8590c', '#f2a900', '#2a9d3f', '#1a6b4f', '#1c7ed6', '#2a3f9d', '#7b2d8e', '#c2255c', '#ffffff'];
// Pour le surlignage et le fond : des teintes claires, sur lesquelles le texte reste lisible.
const SOFT_COLORS = ['#ffff00', '#ffe066', '#ffd8a8', '#ffc9c9', '#fcc2d7', '#eebefa', '#d0bfff', '#a5d8ff', '#99e9f2', '#b2f2bb', '#d8f5a2', '#e9ecef'];
const SIZES = [8, 9, 10, 11, 12, 13, 14, 16, 18, 20, 22, 24, 28, 32, 36, 48, 72];
// Styles de paragraphe proposés : nom interne de LibreOffice → nom affiché.
const STYLES = [['Standard', 'Style par défaut'], ['Text body', 'Corps de texte'], ['Title', 'Titre principal'], ['Subtitle', 'Sous-titre'],
  ['Heading 1', 'Titre 1'], ['Heading 2', 'Titre 2'], ['Heading 3', 'Titre 3'], ['Quotations', 'Citation'], ['List Bullet', 'Liste à puces'], ['List Number', 'Liste numérotée']];
const BASE_FONTS = ['Liberation Sans', 'Liberation Serif', 'Liberation Mono', 'Carlito', 'Caladea', 'DejaVu Sans', 'DejaVu Serif', 'Noto Sans', 'Noto Serif'];

const toolButtons = new Map();   // commande → bouton de la barre
const toolSelects = new Map();   // commande → liste déroulante (police, taille)
const toolStates = new Map();    // commande → dernier état reçu de LibreOffice
const popButtons = new Map();    // commande → bouton du panneau ouvert
const groupOf = new Map();       // commande → { tool, button } du groupe qui la contient

// Les commandes partent l'une après l'autre, avec un court répit : envoyées en rafale, LibreOffice en perdait.
let queue = Promise.resolve();
const run = (command, args) => {
  $('qtcanvas').focus();
  queue = queue.then(() => call('dispatch', { command, args })).catch(fail).then(() => new Promise((done) => setTimeout(done, 40)));
  return queue;
};

function toolButton(tool) {
  const button = document.createElement('button');
  button.innerHTML = ICONS[tool.icon];
  button.title = tool.title;
  button.setAttribute('aria-label', tool.title);
  // pointerdown + preventDefault : le document garde le curseur et la sélection.
  button.addEventListener('pointerdown', (ev) => ev.preventDefault());
  return button;
}

async function fontChoices() {
  const names = new Map();
  const add = (n) => { if (n && !names.has(n.trim().toLowerCase())) names.set(n.trim().toLowerCase(), n.trim()); };
  docFonts.forEach((f) => add(f.family));
  (await fonts.listImported()).forEach((f) => add(f.family));
  BASE_FONTS.forEach(add);
  return [...names.values()].sort((x, y) => x.localeCompare(y, 'fr'));
}

/** Liste déroulante maison (police, taille, style). Contrairement à une liste du navigateur, elle ne prend
 *  pas le focus : le document garde son curseur et sa sélection, et la commande n'est jamais perdue. */
function buildPick(tool) {
  const button = toolButton({ icon: 'caret', title: tool.title });
  button.className = 'pick ' + tool.pick;
  button.insertAdjacentHTML('afterbegin', '<span></span>');
  button.addEventListener('click', async () => {
    if (popoverOpen(tool.pick)) return closePopover();
    const current = button.dataset.value || '';
    const choices = tool.pick === 'font' ? (await fontChoices()).map((f) => [f, f])
      : tool.pick === 'size' ? SIZES.map((n) => [String(n), String(n).replace('.', ',')])
      : STYLES;
    if (current && !choices.some(([value, label]) => value === current || label === current)) choices.unshift([current, current.replace('.', ',')]);
    const list = Object.assign(document.createElement('div'), { className: 'menu list ' + tool.pick });
    for (const [value, label] of choices) {
      const b = document.createElement('button');
      b.textContent = label;
      if (tool.pick === 'font') b.style.fontFamily = `"${value}", sans-serif`;
      if (tool.pick === 'style') b.dataset.style = value;
      b.classList.toggle('on', value === current || label === current);
      b.addEventListener('pointerdown', (ev) => ev.preventDefault());
      b.addEventListener('click', () => {
        closePopover();
        if (tool.pick === 'font') run('CharFontName', { 'CharFontName.FamilyName': value });
        else if (tool.pick === 'size') run('FontHeight', { 'FontHeight.Height': Number(value) });
        else run('StyleApply', { Style: value, FamilyName: 'ParagraphStyles' });
      });
      list.append(b);
    }
    showPopover(tool.pick, button, list);
    list.querySelector('.on')?.scrollIntoView({ block: 'center' });
  });
  return button;
}

/** Actions qui ne sont pas de simples commandes LibreOffice. */
const ACTIONS = {
  duplicate: () => call('duplicate').then(({ done }) => { if (!done) toast("Sélectionnez d'abord une forme."); }),
  distributeX: () => distribute('x'),
  distributeY: () => distribute('y'),
  slidePrev: () => showSlide(-1),
  slideNext: () => showSlide(1),
};
const act = (name) => { $('qtcanvas').focus(); return ACTIONS[name]().catch(fail); };
async function distribute(axis) {
  const { done } = await call('distribute', { axis });
  if (!done) toast('Sélectionnez au moins trois formes (outil flèche, puis encadrez-les).');
}
let slideLabel = null;
// La page affichée change aussi au clavier (Page suivante…) : le compteur suit.
let slideTimer;
for (const type of ['keyup', 'pointerup']) document.addEventListener(type, () => {
  if (!slideLabel || !helper) return;
  clearTimeout(slideTimer);
  slideTimer = setTimeout(() => showSlide().catch(() => {}), 400);
}, true);
async function showSlide(step = 0) {
  const { index, count } = await call('slide', { step });
  if (slideLabel) slideLabel.textContent = (index + 1) + ' / ' + count;
}

async function buildTools() {
  const bar = $('tools');
  bar.replaceChildren();
  for (const map of [toolButtons, toolSelects, toolStates, groupOf]) map.clear();
  slideLabel = null;
  const commands = [];
  for (const group of TOOL_GROUPS) {
    if (!fits(group)) continue;
    const first = bar.children.length;
    if (first) bar.append(Object.assign(document.createElement('span'), { className: 'sep' }));
    for (const tool of group.tools) {
      if (!fits(tool)) continue;
      if (tool.pick) {
        const pick = buildPick(tool);
        toolSelects.set(tool.command, pick);
        commands.push(tool.command);
        bar.append(pick);
        continue;
      }
      if (tool.label) {
        slideLabel = Object.assign(document.createElement('span'), { className: 'label', title: tool.title });
        bar.append(slideLabel);
        continue;
      }
      const button = toolButton(tool);
      if (tool.command) {
        button.addEventListener('click', () => run(tool.command));
        toolButtons.set(tool.command, button);
        commands.push(tool.command);
      } else if (tool.action) {
        button.addEventListener('click', () => act(tool.action));
      } else if (tool.panel) {
        button.addEventListener('click', () => (tool.panel === 'search' ? openSearch(button) : openFormula(button)));
        if (tool.panel === 'search') searchButton = button;
      } else if (tool.toggle === 'select') {
        selectButton = button;
        button.classList.toggle('on', selectMode);
        button.setAttribute('aria-pressed', String(selectMode));
        button.addEventListener('click', () => { setSelect(!selectMode); $('qtcanvas').focus(); });
        commands.push('SelectObject');   // suivi pour connaître l'état réel côté LibreOffice
      } else if (tool.toggle) {
        button.classList.toggle('on', repeatTool);
        button.setAttribute('aria-pressed', String(repeatTool));
        button.addEventListener('click', () => {
          repeatTool = !repeatTool;
          localStorage.setItem('repeatTool', repeatTool ? '1' : '0');
          button.classList.toggle('on', repeatTool);
          button.setAttribute('aria-pressed', String(repeatTool));
          toast(repeatTool ? "Tracé à la suite activé : l'outil choisi reste actif, Échap pour arrêter." : 'Tracé à la suite désactivé.');
          $('qtcanvas').focus();
        });
      } else if (tool.colors) {
        button.addEventListener('click', () => openColors(tool, button));
      } else {
        button.classList.add('group');
        button.insertAdjacentHTML('beforeend', ICONS.caret);
        button.addEventListener('click', () => openGroup(tool, button));
        for (const inner of tool.tools) if (inner.command && fits(inner)) { groupOf.set(inner.command, { tool, button }); commands.push(inner.command); }
      }
      bar.append(button);
    }
    // Dans un document texte, les outils de texte s'effacent quand une forme est sélectionnée.
    if (group.when) for (const el of [...bar.children].slice(first)) el.dataset.when = group.when;
    if (bar.children.length === first + (first ? 1 : 0) && first) bar.lastChild.remove();   // groupe vide : pas de séparateur
  }
  bar.classList.toggle('shape', shapeSelected);
  // LibreOffice nous dira quels outils sont actifs (gras…) ou indisponibles (ligne hors tableau…).
  const { unknown } = await call('watch', { commands: [...new Set(commands)] });
  for (const command of unknown) {
    toolStates.set(command, { unknown: true });
    const el = toolButtons.get(command) || toolSelects.get(command);
    if (el) el.hidden = true;
  }
  if (slideLabel) showSlide().catch(fail);
}

function applyState(button, state) {
  if (!state) return;
  button.hidden = !!state.unknown;
  button.disabled = !state.enabled;
  button.classList.toggle('on', !!state.on);
  button.setAttribute('aria-pressed', String(!!state.on));
}

function toolState({ command, enabled, on, value }) {
  // Formes prédéfinies (« BasicShapes.diamond ») : LibreOffice n'annonce pas leur disponibilité, elles sont toujours proposées.
  const state = { enabled: enabled || command.includes('.'), on, value };
  toolStates.set(command, state);
  if (toolButtons.has(command)) applyState(toolButtons.get(command), state);
  if (popButtons.has(command)) applyState(popButtons.get(command), state);
  const pick = toolSelects.get(command);
  if (pick) {
    pick.disabled = !enabled;
    const text = value == null || value === '' ? '' : String(value);
    pick.dataset.value = text;
    const known = command === 'StyleApply' && STYLES.find(([name, label]) => name === text || label === text);
    pick.firstChild.textContent = known ? known[1] : text.replace('.', ',');
  }
  // Le bouton d'un groupe montre l'outil actif (alignement en cours).
  const group = groupOf.get(command);
  if (group?.tool.reflect && on) {
    const inner = group.tool.tools.find((t) => t.command === command);
    group.button.innerHTML = ICONS[inner.icon] + ICONS.caret;
  }
}

/** Modifie le style des formes sélectionnées (remplissage, contour, flèches…). */
const nextStyle = {};   // style courant : appliqué aussi aux prochaines formes tracées
let arming = false;     // un outil de tracé attend que l'on dessine la forme

let lastTool = null;    // dernier outil de tracé choisi
let lastDrawn = 0;      // moment où la dernière forme a été tracée
let settling = false;   // la forme tracée est en cours de finition (tirets, reprise de l'outil)
let repeatTool = localStorage.getItem('repeatTool') === '1';   // « tracer à la suite »

let selectMode = false;   // mode sélection : les clics choisissent des formes, pas le texte
let selectButton = null;

/** Passe en mode sélection (flèche) ou revient au mode écriture. */
function setSelect(on) {
  selectMode = on;
  selectButton?.classList.toggle('on', on);
  selectButton?.setAttribute('aria-pressed', String(on));
  document.body.classList.toggle('selecting', on);
  if (on) armDrawing(false);
  return call('mode', { select: on }).catch(fail);
}

const TEXT_TOOLS = ['DrawText', 'Text'];
function armDrawing(on, command = lastTool) {
  if (on && selectMode) {   // choisir une forme à tracer fait quitter le mode sélection
    selectMode = false;
    selectButton?.classList.remove('on');
    document.body.classList.remove('selecting');
  }
  arming = on;
  if (on) lastTool = command;
  // Curseur en croix pour tracer, curseur de texte pour la zone de texte.
  document.body.classList.toggle('arming', on && !TEXT_TOOLS.includes(command));
  document.body.classList.toggle('arming-text', on && TEXT_TOOLS.includes(command));
}

function shapeStyle(props) {
  Object.assign(nextStyle, props);
  if (props.LineStyle && props.LineStyle !== 'DASH') delete nextStyle.LineDash;
  if (!shapeSelected) {
    // Un outil attend déjà d'être utilisé : il prend ce style tout de suite.
    if (arming && lastTool) call('armTool', { command: lastTool, props: nextStyle }).catch(fail);
    toast('Style retenu : il sera appliqué aux prochaines formes tracées.');
    $('qtcanvas').focus();
    return;
  }
  call('shapeStyle', { props }).then(({ done }) => { if (!done) toast("Sélectionnez d'abord une forme."); }).catch(fail);
  $('qtcanvas').focus();
}

function showPopover(kind, anchor, ...content) {
  const pop = $('popover');
  popButtons.clear();
  pop.dataset.kind = kind;
  pop.replaceChildren(...content);
  pop.hidden = false;
  const box = anchor.getBoundingClientRect();
  pop.style.top = box.bottom + 6 + 'px';
  pop.style.left = Math.max(8, Math.min(box.left, window.innerWidth - pop.offsetWidth - 8)) + 'px';
}
const popoverOpen = (kind) => !$('popover').hidden && $('popover').dataset.kind === kind;
const popTitle = (text) => Object.assign(document.createElement('p'), { className: 'title', textContent: text });

function openColors(tool, anchor) {
  if (popoverOpen(tool.colors)) return closePopover();
  const grid = Object.assign(document.createElement('div'), { className: 'colors' });
  const pick = (color) => {
    $('tools').style.setProperty(tool.swatch, color || 'transparent');
    // -1 : « automatique / aucun » pour LibreOffice.
    const value = color ? parseInt(color.slice(1), 16) : -1;
    if (tool.shape) {
      const kind = tool.colors === 'FillColor' ? 'FillStyle' : 'LineStyle';
      shapeStyle(color ? { [kind]: 'SOLID', [tool.colors]: value } : { [kind]: 'NONE' });
    } else if (tool.colors === 'CharBackColor') {
      call('highlight', { color: value }).then(({ done }) => { if (!done) toast('Sélectionnez d’abord le texte à surligner.'); }).catch(fail);
      $('qtcanvas').focus();
    } else run(tool.colors, { [tool.colors]: value });
    closePopover();
  };
  for (const color of tool.shape ? [...COLORS, ...SOFT_COLORS] : tool.none ? SOFT_COLORS : COLORS) {
    const b = document.createElement('button');
    b.style.background = color;
    b.title = color;
    b.addEventListener('pointerdown', (ev) => ev.preventDefault());
    b.addEventListener('click', () => pick(color));
    grid.append(b);
  }
  const content = [popTitle(tool.title), grid];
  if (tool.none) {
    const none = Object.assign(document.createElement('button'), { className: 'none', textContent: tool.none });
    none.addEventListener('pointerdown', (ev) => ev.preventDefault());
    none.addEventListener('click', () => pick(null));
    content.push(none);
  }
  showPopover(tool.colors, anchor, ...content);
}

function tableGrid(title) {
  const SIZE = 8;
  const grid = Object.assign(document.createElement('div'), { className: 'grid' });
  const cells = [];
  const show = (rows, cols) => {
    title.textContent = rows ? `Insérer un tableau ${cols} × ${rows}` : 'Insérer un tableau';
    cells.forEach((cell, k) => cell.classList.toggle('in', Math.floor(k / SIZE) < rows && k % SIZE < cols));
  };
  for (let k = 0; k < SIZE * SIZE; k++) {
    const cell = document.createElement('i');
    const rows = Math.floor(k / SIZE) + 1, cols = (k % SIZE) + 1;
    cell.addEventListener('pointerenter', () => show(rows, cols));
    cell.addEventListener('pointerdown', (ev) => ev.preventDefault());
    cell.addEventListener('click', () => { run('InsertTable', { Columns: cols, Rows: rows }); closePopover(); });
    cells.push(cell);
    grid.append(cell);
  }
  grid.addEventListener('pointerleave', () => show(0, 0));
  return grid;
}

function openGroup(tool, anchor) {
  if (popoverOpen(tool.group)) return closePopover();
  const content = [];
  if (tool.grid) {
    const title = popTitle('Insérer un tableau');
    content.push(title, tableGrid(title));
  }
  const list = Object.assign(document.createElement('div'), { className: tool.tiles ? 'tiles' : 'menu' });
  const buttons = [];
  for (const inner of tool.tools) {
    if (!fits(inner)) continue;
    if (inner.rule) { list.append(document.createElement('hr')); continue; }
    const b = toolButton(inner);
    if (!tool.tiles) {
      b.insertAdjacentHTML('beforeend', '<span></span>');
      b.querySelector('span').textContent = inner.title;
    }
    b.addEventListener('click', () => {
      if (inner.props) shapeStyle(inner.props);
      else if (inner.action) act(inner.action);
      else if (tool.group === 'shapes') {
        // L'outil d'abord, puis son style par défaut : l'aperçu du tracé a ainsi les bonnes couleurs.
        call('armTool', { command: inner.command, props: nextStyle }).catch(fail);
        $('qtcanvas').focus();
        armDrawing(true, inner.command);
      } else if (tool.group === 'slides') run(inner.command).then(() => showSlide()).catch(fail);
      else run(inner.command);
      closePopover();
    });
    list.append(b);
    if (inner.command) buttons.push([inner.command, b]);
  }
  if (tool.tiles) content.push(popTitle(tool.title));
  content.push(list);
  showPopover(tool.group, anchor, ...content);
  for (const [command, b] of buttons) { popButtons.set(command, b); applyState(b, toolStates.get(command)); }
}

// ---------- Rechercher et remplacer ----------

let searchButton = null;
let searchText = '';
function openSearch(anchor) {
  if (popoverOpen('search')) return closePopover();
  const field = (label, value) => {
    const input = Object.assign(document.createElement('input'), { type: 'text', value, placeholder: label });
    input.setAttribute('aria-label', label);
    return input;
  };
  const what = field('Rechercher', searchText), by = field('Remplacer par', '');
  const note = Object.assign(document.createElement('p'), { className: 'note' });
  const button = (label, action, primary) => {
    const b = Object.assign(document.createElement('button'), { textContent: label, className: primary ? 'primary' : '' });
    b.addEventListener('click', () => action().catch(fail));
    return b;
  };
  const go = async (args) => {
    searchText = what.value;
    if (!searchText) { note.textContent = 'Tapez le texte à chercher.'; return; }
    const result = await call('find', { text: searchText, ...args });
    note.textContent = result.replaced !== undefined && args.all ? (result.replaced ? result.replaced + ' remplacement' + (result.replaced > 1 ? 's' : '') : 'Texte introuvable.')
      : !result.found ? (result.replaced ? 'Remplacé ; plus aucune occurrence.' : 'Texte introuvable.')
      : result.wrapped ? 'Reprise au début du document.' : '';
  };
  const row = Object.assign(document.createElement('div'), { className: 'row' });
  row.append(button('Suivant', () => go({}), true), button('Remplacer', () => go({ replace: by.value })), button('Tout remplacer', () => go({ replace: by.value, all: true })));
  for (const input of [what, by]) input.addEventListener('keydown', (ev) => {
    if (ev.key === 'Enter') { ev.preventDefault(); go(input === by ? { replace: by.value } : {}).catch(fail); }
    if (ev.key === 'Escape') { closePopover(); $('qtcanvas').focus(); }
  });
  const box = Object.assign(document.createElement('div'), { className: 'form' });
  box.append(what, by, row, note);
  showPopover('search', anchor, popTitle('Rechercher et remplacer'), box);
  what.focus();
  what.select();
}

// ---------- Formules mathématiques ----------

// Modèles proposés : libellé, puis texte dans la syntaxe de LibreOffice Math.
const FORMULAS = [['Fraction', '{a} over {b}'], ['Puissance', 'x^2'], ['Indice', 'x_1'], ['Racine', 'sqrt{x}'], ['Racine n-ième', 'nroot{3}{x}'],
  ['Produit', 'a times b'], ['Division', 'a div b'], ['≤ ≥ ≠', 'a <= b >= c <> d'], ['±', '+- a'], ['Parenthèses', 'left( {a} over {b} right)'],
  ['Vecteur', 'vec u'], ['Angle', 'widehat{ABC}'], ['π', '%pi'], ['Somme', 'sum from{i=1} to{n} i'], ['Système', 'left lbrace stack{x + y = 5 # x - y = 1} right none']];
async function openFormula(anchor) {
  if (popoverOpen('formula')) return closePopover();
  const { text } = await call('formula', { read: true });
  const area = Object.assign(document.createElement('textarea'), { rows: 3, value: text || '', placeholder: 'Par exemple : x = {-b +- sqrt{b^2 - 4ac}} over {2a}' });
  area.setAttribute('aria-label', 'Formule');
  const chips = Object.assign(document.createElement('div'), { className: 'chips' });
  for (const [label, code] of FORMULAS) {
    const b = Object.assign(document.createElement('button'), { textContent: label, title: code });
    b.addEventListener('pointerdown', (ev) => ev.preventDefault());
    b.addEventListener('click', () => { area.setRangeText(code, area.selectionStart, area.selectionEnd, 'end'); area.focus(); });
    chips.append(b);
  }
  const ok = Object.assign(document.createElement('button'), { className: 'primary', textContent: text == null ? 'Insérer' : 'Modifier la formule' });
  const apply = async () => {
    if (!area.value.trim()) return;
    await call('formula', { text: area.value });
    setTimeout(() => call('tidy').catch(() => {}), 400);   // LibreOffice rouvre sa barre d'état après une insertion d'objet
    closePopover();
    $('qtcanvas').focus();
  };
  ok.addEventListener('click', () => apply().catch(fail));
  area.addEventListener('keydown', (ev) => {
    if (ev.key === 'Enter' && (ev.ctrlKey || ev.metaKey)) { ev.preventDefault(); apply().catch(fail); }
    if (ev.key === 'Escape') { closePopover(); $('qtcanvas').focus(); }
  });
  const row = Object.assign(document.createElement('div'), { className: 'row' });
  row.append(ok);
  const box = Object.assign(document.createElement('div'), { className: 'form' });
  box.append(area, chips, row, Object.assign(document.createElement('p'), { className: 'note', textContent: 'Cliquez sur une formule du document, puis sur ce bouton, pour la modifier.' }));
  showPopover('formula', anchor, popTitle(text == null ? 'Insérer une formule' : 'Modifier la formule'), box);
  area.focus();
}

function closePopover() { $('popover').hidden = true; popButtons.clear(); }

/** Petit menu déroulant sous un bouton : [{ icon, label, action }]. */
function openMenu(anchor, items) {
  const pop = $('popover');
  if (!pop.hidden && pop.dataset.kind === 'menu') return closePopover();
  pop.dataset.kind = 'menu';
  const list = document.createElement('div');
  list.className = 'menu';
  for (const item of items) {
    const b = document.createElement('button');
    b.innerHTML = ICONS[item.icon] + '<span></span>';
    b.querySelector('span').textContent = item.label;
    b.addEventListener('click', () => { closePopover(); item.action(); });
    list.append(b);
  }
  pop.replaceChildren(list);
  pop.hidden = false;
  const box = anchor.getBoundingClientRect();
  pop.style.top = box.bottom + 6 + 'px';
  pop.style.left = Math.max(8, Math.min(box.left, window.innerWidth - pop.offsetWidth - 8)) + 'px';
}
document.addEventListener('pointerdown', (ev) => {
  if (!$('popover').hidden && !ev.target.closest('#popover, #tools, #btn-more')) closePopover();
}, true);

// ---------- Dessins : édition dans Draw, puis retour dans le document ----------

// Ces boutons ne prennent pas le focus : LibreOffice doit rester la zone active.
for (const id of ['btn-draw', 'btn-draw-done', 'btn-draw-cancel']) $(id).addEventListener('pointerdown', (ev) => ev.preventDefault());

$('btn-draw').addEventListener('click', () => withBusy(async () => {
  await call('drawStart');
  drawing = true;
  refit();
}));

async function finishDrawing(keep) {
  $('qtcanvas').focus();
  const { replaced, reason } = await call('drawFinish', { keep });
  if (keep && !replaced) console.warn('Retour du dessin impossible :', reason);
  drawing = false;
  shapeSelected = !!replaced;
  refit();
  if (keep && !replaced) toast("Le dessin modifié n'a pas pu être replacé : l'original a été conservé.", true);
}
$('btn-draw-done').addEventListener('click', () => withBusy(() => finishDrawing(true)));
$('btn-draw-cancel').addEventListener('click', () => withBusy(() => finishDrawing(false)));

// ---------- Enregistrement et export ----------

function downloadBlob(blob, name) {
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 10000);
}

async function withBusy(action, quiet = false) {
  if (busy) return;
  busy = true;
  if (!quiet) updateState();
  try { await action(); } catch (e) { fail(e); }
  finally { busy = false; updateState(); }
}

/** Fait écrire le document par LibreOffice et le rend. Tant qu'il n'est pas arrivé à
 *  destination, il reste « modifié » pour l'utilisateur et sert de copie de secours. */
async function produce() {
  backedUp = true;
  await call('save', { path: savePath });
  const data = readDoc();
  dirty = false;
  pending.data = data;
  pending.unsaved = true;
  pending.savedAt = Date.now();
  await store.set('pending', pending);
  const ext = docPath.split('.').pop();
  return { data, blob: new Blob([data], { type: MIME[ext] || 'application/octet-stream' }) };
}
const backup = produce;

async function markSaved() {
  pending.unsaved = false;
  delete pending.savedAt;
  await store.set('pending', pending);
  // Des modifications faites pendant l'envoi restent à enregistrer.
  if (!dirty) { modified = false; backedUp = false; }
}

// Copie de secours régulière : retrouvée à l'accueil si l'onglet est fermé ou plante.
setInterval(() => {
  if (helper && modified && dirty && !busy && !drawing && document.body.classList.contains('ready')) withBusy(backup, true);
}, 30000);

/** À appeler directement depuis un clic : ouvre au besoin l'onglet de connexion Google. */
function ensureDrive() {
  const onDrive = pending.source === 'drive' || (pending.source === 'new' && pending.target?.kind === 'drive');
  if (!onDrive || drive.isConnected()) return Promise.resolve();
  toast('Session Google expirée : reconnexion dans un nouvel onglet…');
  return drive.connectInNewTab();
}

/** Le fichier a changé dans Drive depuis l'ouverture : 'replace', 'copy' ou 'cancel'. */
function askConflict() {
  const dialog = $('conflict-dialog');
  return new Promise((resolve) => {
    dialog.returnValue = 'cancel';
    dialog.addEventListener('close', () => resolve(dialog.returnValue || 'cancel'), { once: true });
    dialog.showModal();
  });
}
for (const b of document.querySelectorAll('#conflict-dialog button')) b.addEventListener('click', () => $('conflict-dialog').close(b.value));

const copyName = (name) => name.replace(/(\.\w+)?$/, ' (copie)$1');

/** Enregistre le document sous un autre nom, à côté de l'original ; on continue ensuite sur la copie. */
async function saveCopy(blob, name) {
  if (pending.source === 'drive') {
    const info = await drive.create(name, pending.parent, blob);
    Object.assign(pending, { driveId: info.id, name: info.name, rev: revision(info), parent: info.parents?.[0] || pending.parent });
    $('doc-name').textContent = pending.name;
    document.title = pending.name + ' – Retouche ODF';
    history.replaceState(null, '', 'office.html?drive=' + encodeURIComponent(pending.driveId));
    remember();
    await markSaved();
    toast('Copie enregistrée dans Drive : vous travaillez maintenant sur « ' + pending.name + ' ».');
  } else {
    downloadBlob(blob, name);
    toast('Copie téléchargée.');
  }
}

/** Premier enregistrement d'un nouveau document : on lui donne un nom et une destination
 *  (le dossier d'où il a été créé). À appeler directement depuis le clic. */
function placeNewDocument() {
  const ext = docPath.split('.').pop();
  let name = prompt('Nom du document :', pending.name);
  if (!name || !name.trim()) return null;
  name = name.trim();
  if (!name.toLowerCase().endsWith('.' + ext)) name += '.' + ext;
  const target = pending.target;
  let handle = Promise.resolve(null);
  if (target?.kind === 'local') {
    handle = target.dir.requestPermission({ mode: 'readwrite' })
      .then((state) => { if (state !== 'granted') throw new Error('Écriture dans le dossier refusée par le navigateur.'); return target.dir.getFileHandle(name, { create: true }); });
  } else if (target?.kind !== 'drive' && 'showSaveFilePicker' in window) {
    handle = window.showSaveFilePicker({ suggestedName: name });
  }
  // L'erreur éventuelle (choix annulé…) est examinée plus tard, au moment d'écrire.
  return { name, handle: handle.catch((error) => ({ error })) };
}

$('btn-save').addEventListener('click', () => {
  const fresh = pending.source === 'new' ? placeNewDocument() : null;
  if (pending.source === 'new' && !fresh) return;
  // La connexion Google doit être lancée directement par le clic (ouverture d'un onglet).
  const connected = ensureDrive();
  withBusy(async () => {
    await connected;
    const { blob } = await produce();
    if (fresh) {
      const handle = await fresh.handle;
      if (handle?.error) { if (handle.error.name === 'AbortError') return; throw handle.error; }
      pending.name = handle?.name || fresh.name;
      if (handle) {
        const writable = await handle.createWritable();
        await writable.write(blob);
        await writable.close();
        Object.assign(pending, { source: 'local', handle });
        toast('Fichier enregistré.');
      } else if (pending.target?.kind === 'drive') {
        const info = await drive.create(pending.name, pending.target.parent, blob);
        Object.assign(pending, { source: 'drive', driveId: info.id, name: info.name, rev: revision(info), parent: info.parents?.[0] || pending.target.parent });
        history.replaceState(null, '', 'office.html?drive=' + encodeURIComponent(pending.driveId));
        toast('Enregistré dans Google Drive.');
      } else {
        downloadBlob(blob, pending.name);
        Object.assign(pending, { source: 'local' });
        toast('Fichier téléchargé.');
      }
      delete pending.target;
      $('doc-name').textContent = pending.name;
      document.title = pending.name + ' – Retouche ODF';
      remember();
    } else if (pending.source === 'drive') {
      // Protection contre l'écrasement : le fichier a-t-il changé ailleurs depuis l'ouverture ?
      const now = await drive.meta(pending.driveId);
      if (pending.rev && revision(now) !== pending.rev) {
        const choice = await askConflict();
        if (choice === 'cancel') return;
        if (choice === 'copy') return saveCopy(blob, copyName(pending.name));
      }
      const info = await drive.upload(pending.driveId, blob);
      pending.rev = revision(info);
      toast('Enregistré dans Google Drive.');
    } else if (pending.handle) {
      const writable = await pending.handle.createWritable();
      await writable.write(blob);
      await writable.close();
      toast('Fichier enregistré.');
    } else {
      downloadBlob(blob, pending.name);
      toast('Fichier téléchargé.');
    }
    await markSaved();
  });
});

async function exportPdf() {
  await call('pdf', { path: '/tmp/export.pdf' });
  return new Blob([window.FS.readFile('/tmp/export.pdf').slice()], { type: 'application/pdf' });
}
const pdfName = () => pending.name.replace(/\.\w+$/, '') + '.pdf';

$('btn-pdf').addEventListener('click', () => withBusy(async () => {
  downloadBlob(await exportPdf(), pdfName());
  toast('PDF exporté.');
}));

// Menu « Plus » : copie, PDF dans Drive, lien direct.
$('btn-more').addEventListener('click', () => {
  const onDrive = pending.source === 'drive';
  openMenu($('btn-more'), [
    { icon: 'copy', label: 'Enregistrer une copie…', action: () => {
      const name = prompt('Nom de la copie :', copyName(pending.name));
      if (!name) return;
      const connected = ensureDrive();
      withBusy(async () => { await connected; const { blob } = await produce(); await saveCopy(blob, name.trim()); });
    } },
    onDrive && { icon: 'cloud', label: 'Exporter le PDF dans Drive', action: () => {
      const connected = ensureDrive();
      withBusy(async () => {
        await connected;
        await drive.createOrReplace(pdfName(), pending.parent, await exportPdf());
        toast('« ' + pdfName() + ' » enregistré dans Drive, à côté du document.');
      });
    } },
    onDrive && { icon: 'history', label: 'Versions précédentes…', action: () => showVersions().catch(fail) },
    onDrive && { icon: 'link', label: 'Copier le lien direct', action: async () => {
      try { await navigator.clipboard.writeText(location.href); toast('Lien copié : il rouvre directement ce document.'); }
      catch { prompt('Lien direct vers ce document :', location.href); }
    } },
  ].filter(Boolean));
});

// ---------- Versions précédentes (historique de Google Drive) ----------

async function showVersions() {
  await ensureDrive();
  const list = $('versions-list');
  list.replaceChildren(emptyRow('Chargement…'));
  $('versions-dialog').showModal();
  const versions = await drive.revisions(pending.driveId);
  const when = (time) => new Date(time).toLocaleString('fr-FR', { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric', hour: '2-digit', minute: '2-digit' });
  list.replaceChildren(...versions.map((version, rank) => {
    const li = document.createElement('li');
    const name = Object.assign(document.createElement('span'), { className: 'name', textContent: when(version.modifiedTime) });
    const who = version.lastModifyingUser?.displayName;
    const state = Object.assign(document.createElement('span'), { className: 'state', textContent: [who, version.size ? Math.max(1, Math.round(version.size / 1024)) + ' Ko' : ''].filter(Boolean).join(' · ') });
    li.append(name, state);
    if (rank === 0) state.textContent = 'version actuelle' + (state.textContent ? ' · ' + state.textContent : '');
    else {
      const open = Object.assign(document.createElement('button'), { textContent: 'Rouvrir' });
      open.addEventListener('click', () => openVersion(version, when(version.modifiedTime)).catch(fail));
      li.append(open);
    }
    return li;
  }));
  if (versions.length < 2) list.append(emptyRow("Drive n'a pas d'autre version de ce document."));
}
$('btn-versions-close').addEventListener('click', () => $('versions-dialog').close());

/** Charge une ancienne version à la place du document affiché ; elle n'est écrite dans Drive que si l'on enregistre. */
async function openVersion(version, label) {
  if (modified && !confirm('Les modifications non enregistrées seront perdues. Rouvrir la version du ' + label + ' ?')) return;
  $('versions-dialog').close();
  toast('Téléchargement de la version du ' + label + '…');
  const data = await drive.downloadRevision(pending.driveId, version.id);
  // Même mécanisme que la copie de secours : la page se recharge sur ce contenu, marqué « non enregistré ».
  pending = { ...pending, data, unsaved: true, savedAt: Date.now() };
  await store.set('pending', pending);
  modified = false;
  sessionStorage.setItem('handoff', '1');
  location.reload();
}

$('btn-back').addEventListener('click', () => {
  if (batch || document.body.classList.contains('batch')) { location.href = './'; return; }   // export d'un dossier : rien à protéger ni à effacer
  if (modified && !confirm('Des modifications ne sont pas enregistrées. Quitter quand même ?')) return;
  modified = false;
  store.remove('pending').finally(() => { location.href = './'; });
});

window.addEventListener('beforeunload', (ev) => { if (modified) ev.preventDefault(); });

// Accès direct pour les tests automatisés.
window.retoucheOffice = { call, backup: () => withBusy(backup, true), get shapeSelected() { return shapeSelected; }, get drawing() { return drawing; }, get modified() { return modified; }, toolState: (c) => toolStates.get(c), get ready() { return document.body.classList.contains('ready'); } };

prepare().catch(showFatal);
