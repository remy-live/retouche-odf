// Éditeur complet : le vrai LibreOffice (compilé en WebAssembly, projet
// ZetaOffice) tourne dans la page. Rendu et édition sont donc ceux de
// LibreOffice ; cette page s'occupe des polices, de l'ouverture et de
// l'enregistrement.

import { ZetaHelperMain } from './vendor/zetajs/zetaHelper.js';
import * as store from './store.js';
import * as fonts from './fonts.js';
import * as drive from './drive.js';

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

function splash(title, text = '', withContinue = false) {
  $('splash-title').textContent = title;
  $('splash-text').textContent = text;
  $('splash-actions').hidden = !withContinue;
}

function updateState() {
  $('doc-state').textContent = modified ? '● modifications non enregistrées' : '';
  $('btn-save').disabled = !helper || busy;
  $('btn-pdf').disabled = !helper || busy;
  for (const el of document.querySelectorAll('#edit-tools button, #full-ui')) el.disabled = !helper;
  $('btn-draw').hidden = !(helper && docKind === 'writer' && shapeSelected && !drawing);
  $('draw-tools').hidden = !drawing;
  document.body.classList.toggle('drawing', drawing);
  $('btn-save').textContent = pending?.source === 'drive' ? 'Enregistrer dans Drive'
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
  else if (d.event === 'modified') { modified = d.value; updateState(); }
  else if (d.event === 'selection') { shapeSelected = d.shape; updateState(); }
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
    state.textContent = f.source === 'fontsource' ? 'téléchargée automatiquement' : f.file;
    const del = document.createElement('button');
    del.textContent = 'Retirer';
    del.addEventListener('click', async () => { await fonts.removeFont(f.id); markFontsChanged(); renderFonts(); });
    li.append(name, state, del);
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
    if (added.length) { markFontsChanged(); toast(added.map((f) => f.family).join(', ') + ' : ajoutée' + (added.length > 1 ? 's' : '') + '.'); }
  } catch (e) { fail(e); }
  ev.target.value = '';
  const rows = await renderFonts();
  if (!helper) describeMissing(rows);
});

/** Recharge l'éditeur pour appliquer de nouvelles polices, sans perdre le travail en cours. */
$('btn-reload').addEventListener('click', async () => {
  try {
    if (helper && modified) {
      await call('save', { path: savePath });
      pending.data = readDoc();
      pending.unsaved = true;
      await store.set('pending', pending);
    }
    modified = false;
    location.reload();
  } catch (e) { fail(e); }
});

function describeMissing(rows) {
  const missing = rows.filter((f) => f.state === 'missing').map((f) => f.family);
  if (!missing.length) return start();
  splash(
    missing.length > 1 ? 'Polices manquantes' : 'Police manquante',
    missing.join(', ') + (missing.length > 1 ? ' ne sont pas disponibles' : " n'est pas disponible")
      + ' : le rendu différera de celui de votre ordinateur. Importez-' + (missing.length > 1 ? 'les' : 'la')
      + ' avec le bouton « Polices », ou ouvrez le document tel quel.',
    true,
  );
}
$('btn-continue').addEventListener('click', () => start());

// ---------- Démarrage ----------

async function prepare() {
  pending = await store.get('pending');
  if (!pending) {
    splash('Aucun document à ouvrir', "Revenez à l'accueil pour choisir un document.");
    return;
  }
  $('doc-name').textContent = pending.name;
  document.title = pending.name + ' – Retouche ODF';
  modified = !!pending.unsaved;
  updateState();

  splash('Analyse des polices…');
  try { docFonts = await fonts.documentFonts(pending.data); } catch { docFonts = []; }
  let rows = fonts.status(docFonts, await fonts.listImported());
  for (const f of rows.filter((r) => r.state === 'missing')) {
    splash('Recherche de la police « ' + f.family + ' »…', 'Téléchargement automatique des polices libres.');
    await fonts.fetchFromFontsource(f.family);
  }
  rows = fonts.status(docFonts, await fonts.listImported());
  describeMissing(rows);
}

let started = false;
async function start() {
  if (started) return;
  started = true;
  if (!window.crossOriginIsolated) {
    splash('Navigateur non compatible', "Cette page n'a pas pu activer l'isolation nécessaire à LibreOffice. Rechargez la page ; si le message persiste, l'hébergement doit envoyer les en-têtes COOP et COEP.");
    return;
  }
  splash('Chargement de LibreOffice…', 'La première fois, environ 50 Mo sont téléchargés ; les fois suivantes, le démarrage prend quelques secondes.');
  try {
    // Fichiers à déposer dans LibreOffice avant son démarrage : polices et césure française.
    const files = [];
    for (const f of await fonts.listImported()) {
      files.push([FONT_DIR + f.id.replace(/[^\w.-]/g, '_') + (/\.(ttf|otf|ttc)$/i.test(f.id) ? '' : '.ttf'), new Uint8Array(f.data)]);
    }
    const hyph = await fetch('vendor/hyphen/hyph_fr.dic');
    if (hyph.ok) files.push([HYPH_PATH, new Uint8Array(await hyph.arrayBuffer())]);

    const zHM = new ZetaHelperMain('office_thread.js', { threadJsType: 'module', wasmPkg: 'free' });
    zHM.Module.preRun = [() => {
      for (const [path, data] of files) {
        window.FS.mkdirTree(path.slice(0, path.lastIndexOf('/')));
        window.FS.writeFile(path, data);
      }
    }];
    zHM.start(() => {
      zHM.thrPort.onmessage = (e) => onThreadMessage(e, () => openDocument(zHM).catch(showFatal));
    });
  } catch (e) { showFatal(e); }
}

function showFatal(e) {
  console.error(e);
  document.body.classList.remove('ready');
  splash("Impossible d'ouvrir le document", e.message || String(e));
}

async function openDocument(zHM) {
  helper = zHM;
  splash('Ouverture du document…');
  const ext = (/\.(\w+)$/.exec(pending.name)?.[1] || 'odt').toLowerCase();
  docPath = '/tmp/document.' + ext;
  savePath = '/tmp/enregistre.' + ext;
  window.FS.writeFile(docPath, new Uint8Array(pending.data));
  docKind = (await call('load', { path: docPath })).kind;
  await call('ui', { full: $('full-ui').checked });
  document.body.classList.add('ready');
  // Fait correspondre la fenêtre de LibreOffice à la taille de la zone d'affichage.
  window.dispatchEvent(new Event('resize'));
  setTimeout(() => window.dispatchEvent(new Event('resize')), 500);
  $('qtcanvas').focus();
  fontsChanged = false;
  updateState();
}

const readDoc = () => window.FS.readFile(savePath).slice().buffer;

// ---------- Interface épurée / complète, annulation, zoom ----------

$('full-ui').checked = localStorage.getItem('officeFullUi') === '1';
$('full-ui').addEventListener('change', async () => {
  localStorage.setItem('officeFullUi', $('full-ui').checked ? '1' : '0');
  try {
    await call('ui', { full: $('full-ui').checked });
    window.dispatchEvent(new Event('resize'));
  } catch (e) { fail(e); }
  $('qtcanvas').focus();
});

for (const button of document.querySelectorAll('#edit-tools button')) {
  // pointerdown + preventDefault : le document garde le curseur de saisie.
  button.addEventListener('pointerdown', (ev) => ev.preventDefault());
  button.addEventListener('click', () => {
    call('dispatch', { command: button.dataset.command }).catch(fail);
    $('qtcanvas').focus();
  });
}

// ---------- Dessins : édition dans Draw, puis retour dans le document ----------

const refit = () => {
  window.dispatchEvent(new Event('resize'));
  setTimeout(() => window.dispatchEvent(new Event('resize')), 500);
  $('qtcanvas').focus();
};

// Ces boutons ne prennent pas le focus : LibreOffice doit rester la zone active.
for (const id of ['btn-draw', 'btn-draw-done', 'btn-draw-cancel']) $(id).addEventListener('pointerdown', (ev) => ev.preventDefault());

$('btn-draw').addEventListener('click', () => withBusy(async () => {
  await call('drawStart');
  drawing = true;
  refit();
}));

async function finishDrawing(keep) {
  $('qtcanvas').focus();
  const { replaced } = await call('drawFinish', { keep });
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

async function withBusy(action) {
  if (busy) return;
  busy = true;
  updateState();
  try { await action(); } catch (e) { fail(e); }
  finally { busy = false; updateState(); }
}

$('btn-save').addEventListener('click', () => {
  // La connexion Google doit être lancée directement par le clic (ouverture d'un onglet).
  let connected = Promise.resolve();
  if (pending.source === 'drive' && !drive.isConnected()) {
    toast('Connexion à Google dans un nouvel onglet…');
    connected = drive.connectInNewTab();
  }
  withBusy(async () => {
    await connected;
    await call('save', { path: savePath });
    const data = readDoc();
    const ext = docPath.split('.').pop();
    const blob = new Blob([data], { type: MIME[ext] || 'application/octet-stream' });
    if (pending.source === 'drive') {
      await drive.upload(pending.driveId, blob);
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
    pending.data = data;
    pending.unsaved = false;
    await store.set('pending', pending);
    modified = false;
  });
});

$('btn-pdf').addEventListener('click', () => withBusy(async () => {
  await call('pdf', { path: '/tmp/export.pdf' });
  const data = window.FS.readFile('/tmp/export.pdf').slice();
  downloadBlob(new Blob([data], { type: 'application/pdf' }), pending.name.replace(/\.\w+$/, '') + '.pdf');
  toast('PDF exporté.');
}));

$('btn-back').addEventListener('click', () => {
  if (modified && !confirm('Des modifications ne sont pas enregistrées. Quitter quand même ?')) return;
  modified = false;
  store.remove('pending').finally(() => { location.href = './'; });
});

window.addEventListener('beforeunload', (ev) => { if (modified) ev.preventDefault(); });

// Accès direct pour les tests automatisés.
window.retoucheOffice = { call, get shapeSelected() { return shapeSelected; }, get drawing() { return drawing; }, get modified() { return modified; }, get ready() { return document.body.classList.contains('ready'); } };

prepare().catch(showFatal);
