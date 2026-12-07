// Éditeur complet : le vrai LibreOffice (compilé en WebAssembly, projet
// ZetaOffice) tourne dans la page. Rendu et édition sont donc ceux de
// LibreOffice ; cette page s'occupe des polices, de l'ouverture et de
// l'enregistrement.

import { ZetaHelperMain } from './vendor/zetajs/zetaHelper.js';
import * as store from './store.js';
import * as fonts from './fonts.js';
import * as drive from './drive.js';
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
  $('full-ui').disabled = !helper;
  // La barre d'outils maison accompagne l'interface épurée ; LibreOffice et Draw ont les leurs.
  const toolsOn = !!helper && document.body.classList.contains('ready') && !drawing && !$('full-ui').checked;
  if (toolsOn !== document.body.classList.contains('tools-on')) {
    document.body.classList.toggle('tools-on', toolsOn);
    refit();
  }
  $('btn-draw').hidden = !(helper && docKind === 'writer' && shapeSelected && !drawing);
  $('draw-tools').hidden = !drawing;
  document.body.classList.toggle('drawing', drawing);
  $('btn-save').querySelector('.label').textContent = pending?.source === 'drive' ? 'Enregistrer dans Drive'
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
  await buildTools();
  document.body.classList.add('ready');
  fontsChanged = false;
  updateState();
  refit();
}

const readDoc = () => window.FS.readFile(savePath).slice().buffer;

// ---------- Interface épurée / complète ----------

// Fait correspondre la fenêtre de LibreOffice à la taille de la zone d'affichage.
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

// ---------- Barre d'outils de l'interface épurée ----------

// Chaque outil envoie une commande LibreOffice (« .uno:… »).
const TOOL_GROUPS = [
  { tools: [
    { command: 'Undo', icon: 'undo', title: 'Annuler' },
    { command: 'Redo', icon: 'redo', title: 'Rétablir' },
  ] },
  { writer: true, tools: [
    { command: 'Bold', icon: 'bold', title: 'Gras' },
    { command: 'Italic', icon: 'italic', title: 'Italique' },
    { command: 'Underline', icon: 'underline', title: 'Souligné' },
    { command: 'Grow', icon: 'grow', title: 'Agrandir le texte' },
    { command: 'Shrink', icon: 'shrink', title: 'Réduire le texte' },
    { popover: 'colors', icon: 'color', title: 'Couleur du texte' },
  ] },
  { writer: true, tools: [
    { command: 'LeftPara', icon: 'left', title: 'Aligner à gauche' },
    { command: 'CenterPara', icon: 'center', title: 'Centrer' },
    { command: 'RightPara', icon: 'right', title: 'Aligner à droite' },
    { command: 'JustifyPara', icon: 'justify', title: 'Justifier' },
    { command: 'DefaultBullet', icon: 'bullets', title: 'Liste à puces' },
    { command: 'DefaultNumbering', icon: 'numbers', title: 'Liste numérotée' },
  ] },
  { writer: true, tools: [
    { popover: 'table', icon: 'table', title: 'Insérer un tableau' },
    { command: 'InsertRowsAfter', icon: 'rowAdd', title: 'Ajouter une ligne en dessous' },
    { command: 'InsertColumnsAfter', icon: 'colAdd', title: 'Ajouter une colonne à droite' },
    { command: 'DeleteRows', icon: 'rowDelete', title: 'Supprimer la ligne' },
    { command: 'DeleteColumns', icon: 'colDelete', title: 'Supprimer la colonne' },
    { command: 'MergeCells', icon: 'merge', title: 'Fusionner les cellules sélectionnées' },
  ] },
  { writer: true, tools: [
    { command: 'Line', icon: 'line', title: 'Tracer une ligne' },
    { command: 'Rect', icon: 'rect', title: 'Tracer un rectangle' },
    { command: 'Ellipse', icon: 'ellipse', title: 'Tracer une ellipse' },
    { command: 'DrawText', icon: 'textbox', title: 'Zone de texte' },
    { command: 'InsertPagebreak', icon: 'pagebreak', title: 'Saut de page' },
  ] },
  { tools: [
    { command: 'ZoomMinus', icon: 'zoomOut', title: "Réduire l'affichage" },
    { command: 'ZoomPlus', icon: 'zoomIn', title: "Agrandir l'affichage" },
    { command: 'ZoomPageWidth', icon: 'fitWidth', title: 'Ajuster à la largeur de la page', writer: true },
  ] },
];

const COLORS = ['#000000', '#555555', '#c9211e', '#e8590c', '#f2a900', '#2a9d3f', '#1a6b4f', '#1c7ed6', '#2a3f9d', '#7b2d8e', '#c2255c', '#ffffff'];
const toolButtons = new Map();

const run = (command, args) => { call('dispatch', { command, args }).catch(fail); $('qtcanvas').focus(); };

async function buildTools() {
  const bar = $('tools');
  bar.replaceChildren();
  toolButtons.clear();
  for (const group of TOOL_GROUPS) {
    if (group.writer && docKind !== 'writer') continue;
    if (bar.children.length) bar.append(Object.assign(document.createElement('span'), { className: 'sep' }));
    for (const tool of group.tools) {
      if (tool.writer && docKind !== 'writer') continue;
      const button = document.createElement('button');
      button.innerHTML = ICONS[tool.icon];
      button.title = tool.title;
      button.setAttribute('aria-label', tool.title);
      // pointerdown + preventDefault : le document garde le curseur et la sélection.
      button.addEventListener('pointerdown', (ev) => ev.preventDefault());
      if (tool.command) {
        button.addEventListener('click', () => run(tool.command));
        toolButtons.set(tool.command, button);
      } else button.addEventListener('click', () => openPopover(tool.popover, button));
      bar.append(button);
    }
  }
  // LibreOffice nous dira quels outils sont actifs (gras…) ou indisponibles (ligne hors tableau…).
  const { unknown } = await call('watch', { commands: [...toolButtons.keys()] });
  for (const command of unknown) toolButtons.get(command).hidden = true;
}

function toolState({ command, enabled, on }) {
  const button = toolButtons.get(command);
  if (!button) return;
  button.disabled = !enabled;
  button.classList.toggle('on', on);
  button.setAttribute('aria-pressed', String(on));
}

function openPopover(kind, anchor) {
  const pop = $('popover');
  if (!pop.hidden && pop.dataset.kind === kind) return closePopover();
  pop.dataset.kind = kind;
  pop.replaceChildren();
  const title = Object.assign(document.createElement('p'), { className: 'title' });
  pop.append(title);
  if (kind === 'colors') {
    title.textContent = 'Couleur du texte';
    const grid = Object.assign(document.createElement('div'), { className: 'colors' });
    for (const color of COLORS) {
      const b = document.createElement('button');
      b.style.background = color;
      b.title = color;
      b.addEventListener('pointerdown', (ev) => ev.preventDefault());
      b.addEventListener('click', () => {
        $('tools').style.setProperty('--swatch', color);
        run('Color', { Color: parseInt(color.slice(1), 16) });
        closePopover();
      });
      grid.append(b);
    }
    pop.append(grid);
  } else {
    const SIZE = 8;
    title.textContent = 'Tableau';
    const grid = Object.assign(document.createElement('div'), { className: 'grid' });
    const cells = [];
    const show = (rows, cols) => {
      title.textContent = rows ? `Tableau ${cols} × ${rows}` : 'Tableau';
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
    pop.append(grid);
  }
  pop.hidden = false;
  const box = anchor.getBoundingClientRect();
  pop.style.top = box.bottom + 6 + 'px';
  pop.style.left = Math.max(8, Math.min(box.left, window.innerWidth - pop.offsetWidth - 8)) + 'px';
}

function closePopover() { $('popover').hidden = true; }
document.addEventListener('pointerdown', (ev) => {
  if (!$('popover').hidden && !ev.target.closest('#popover, #tools')) closePopover();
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
