import { OdfDocument, MIME_TYPES } from './odf.js';
import * as drive from './drive.js';
import * as store from './store.js';
import { ICONS } from './icons.js';

const $ = (id) => document.getElementById(id);
const home = $('home'), editor = $('editor'), list = $('paragraphs');

/** Document ouvert : { doc, name, source: 'drive' | 'local', driveId?, handle? } */
let current = null;
let saving = false;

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

// ---------- Accueil : fichier local ----------

const canPickInPlace = 'showOpenFilePicker' in window;

$('btn-local').addEventListener('click', async () => {
  if (!canPickInPlace) return $('file-input').click();
  try {
    const [handle] = await window.showOpenFilePicker({
      types: [{ description: 'Documents OpenDocument', accept: { 'application/vnd.oasis.opendocument.text': ['.odt', '.ott'], 'application/vnd.oasis.opendocument.graphics': ['.odg', '.otg'], 'application/vnd.oasis.opendocument.presentation': ['.odp', '.otp'], 'application/vnd.oasis.opendocument.spreadsheet': ['.ods'] } }],
    });
    const file = await handle.getFile();
    await openDocument(await file.arrayBuffer(), { name: file.name, source: 'local', handle });
  } catch (e) { if (e.name !== 'AbortError') fail(e); }
});

$('file-input').addEventListener('change', async (ev) => {
  const file = ev.target.files[0];
  ev.target.value = '';
  if (!file) return;
  try { await openDocument(await file.arrayBuffer(), { name: file.name, source: 'local' }); }
  catch (e) { fail(e); }
});

// ---------- Accueil : Google Drive ----------

const clientIdInput = $('client-id');
clientIdInput.value = localStorage.getItem('googleClientId') || '';
clientIdInput.addEventListener('change', () => localStorage.setItem('googleClientId', clientIdInput.value.trim()));

function requireClientId() {
  if (drive.clientId()) return;
  $('settings').open = true;
  clientIdInput.focus();
  throw new Error("Renseignez d'abord l'identifiant client Google dans les réglages.");
}

// Emplacement affiché : une vue (Mon Drive, partagés…) et le chemin parcouru dans ses dossiers.
// Il est mémorisé : on retrouve le dossier de cours où l'on était.
const VIEWS = { root: 'Mon Drive', shared: 'Partagés avec moi', drives: 'Drives partagés', starred: 'Favoris', recent: 'Récents' };
let place = { view: 'root', path: [] };
try {
  const saved = JSON.parse(localStorage.getItem('drivePlace'));
  if (saved && VIEWS[saved.view] && Array.isArray(saved.path)) place = saved;
} catch { /* emplacement par défaut */ }
$('drive-sort').value = localStorage.getItem('driveSort') || 'name';
let listing = 0;

const FILE_ICON = { 'application/vnd.oasis.opendocument.spreadsheet': 'sheet', 'application/vnd.oasis.opendocument.graphics': 'drawing', 'application/vnd.oasis.opendocument.presentation': 'slides' };
const shortDate = (time) => new Date(time).toLocaleDateString('fr-FR', { day: 'numeric', month: 'short', year: 'numeric' });

function fileRow(file, onClick) {
  const li = document.createElement('li'), b = document.createElement('button');
  const folder = drive.isFolder(file);
  li.className = folder ? 'folder' : 'file';
  b.innerHTML = ICONS[folder ? 'folder' : FILE_ICON[file.mimeType] || 'doc'];
  const name = document.createElement('span'), date = document.createElement('span');
  name.className = 'name'; name.textContent = file.name;
  date.className = 'date'; date.textContent = !folder && (file.modifiedTime || file.time) ? shortDate(file.modifiedTime || file.time) : '';
  b.append(name, date);
  b.addEventListener('click', onClick);
  li.append(b);
  return li;
}

function renderPath() {
  const nav = $('drive-path');
  const crumbs = [{ name: VIEWS[place.view], depth: 0 }, ...place.path.map((p, i) => ({ name: p.name, depth: i + 1 }))];
  nav.replaceChildren(...crumbs.flatMap((c, i) => {
    const b = document.createElement('button');
    b.textContent = c.name;
    if (i < crumbs.length - 1) b.addEventListener('click', () => go(place.view, place.path.slice(0, c.depth)));
    const sep = document.createElement('span');
    sep.className = 'sep'; sep.textContent = '›';
    return i ? [sep, b] : [b];
  }));
  for (const b of $('drive-views').children) b.classList.toggle('on', b.dataset.view === place.view);
}

function go(view, path) {
  place = { view, path };
  localStorage.setItem('drivePlace', JSON.stringify(place));
  $('drive-search').value = '';
  return refreshDriveList();
}

async function refreshDriveList() {
  const status = $('drive-status'), ul = $('drive-list');
  const text = $('drive-search').value.trim();
  const turn = ++listing;
  status.textContent = 'Chargement…';
  $('drive-path').hidden = !!text;
  renderPath();
  try {
    const here = place.path.at(-1);
    let files = text ? await drive.search(text)
      : here ? await drive.listFolder(here.id)
      : place.view === 'root' ? await drive.listFolder('root')
      : place.view === 'shared' ? await drive.listShared()
      : place.view === 'drives' ? await drive.listSharedDrives()
      : place.view === 'starred' ? await drive.listStarred()
      : await drive.listRecent();
    if (turn !== listing) return; // une demande plus récente est en cours
    if ($('drive-sort').value === 'date' || (place.view === 'recent' && !here && !text)) {
      files = [...files].sort((a, b) => drive.isFolder(b) - drive.isFolder(a) || (b.modifiedTime || '').localeCompare(a.modifiedTime || ''));
    } else {
      files = [...files].sort((a, b) => drive.isFolder(b) - drive.isFolder(a) || a.name.localeCompare(b.name, 'fr', { numeric: true, sensitivity: 'base' }));
    }
    ul.replaceChildren(...files.map((f) => fileRow(f, () => {
      if (drive.isFolder(f)) go(place.view, [...(text ? [] : place.path), { id: f.id, name: f.name }]);
      else openFromDrive(f);
    })));
    status.textContent = files.length ? '' : text ? 'Aucun dossier ni document ne porte ce nom.' : 'Aucun dossier ni document LibreOffice ici.';
  } catch (e) {
    if (turn !== listing) return;
    status.textContent = '';
    ul.replaceChildren();
    if (e.expired) { status.textContent = 'Session Google expirée.'; return drive.connectByRedirect(); }
    fail(e);
  }
}

for (const b of $('drive-views').children) b.addEventListener('click', () => go(b.dataset.view, []));
$('drive-sort').addEventListener('change', () => { localStorage.setItem('driveSort', $('drive-sort').value); refreshDriveList(); });

$('btn-drive').addEventListener('click', async () => {
  try {
    requireClientId();
    if (!drive.isConnected()) return drive.connectByRedirect();
    await showDrivePanel();
  } catch (e) { fail(e); }
});

async function showDrivePanel() {
  $('drive-panel').hidden = false;
  await refreshDriveList();
}

function renderRecent() {
  const files = drive.clientId() ? drive.recentlyOpened() : [];
  $('recent-panel').hidden = !files.length;
  $('recent-list').replaceChildren(...files.slice(0, 5).map((f) => fileRow(f, () => openFromDrive(f))));
}
renderRecent();

// Retour de la connexion Google (redirection).
try {
  const mode = drive.consumeRedirect();
  if (mode === 'tab') {
    // Onglet ouvert par l'éditeur uniquement pour se connecter : il a fini son travail.
    window.close();
    toast('Connexion réussie : vous pouvez fermer cet onglet.');
  } else if (mode === 'page') {
    const back = drive.takeReturnTo();
    if (back) location.replace(back); else showDrivePanel();
  } else if (drive.isConnected()) showDrivePanel();
} catch (e) { fail(e); }

let searchTimer;
$('drive-search').addEventListener('input', () => {
  clearTimeout(searchTimer);
  searchTimer = setTimeout(refreshDriveList, 350);
});

const officeUrl = (id) => 'office.html?drive=' + encodeURIComponent(id);

async function openFromDrive(file) {
  try {
    if (editorMode() === 'full') {
      // L'éditeur complet télécharge lui-même le document : son adresse est un lien direct vers lui.
      if (!drive.isConnected()) return drive.connectByRedirect(officeUrl(file.id));
      location.href = officeUrl(file.id);
      return;
    }
    if (!drive.isConnected()) return drive.connectByRedirect();
    toast('Ouverture de « ' + file.name + ' »…');
    const info = await drive.meta(file.id);
    if (!Object.values(MIME_TYPES).includes(info.mimeType)) throw new Error("La correction rapide n'ouvre que les textes, dessins et présentations : utilisez l'éditeur complet.");
    await openDocument(await drive.download(file.id), { name: info.name, source: 'drive', driveId: file.id, rev: info.headRevisionId || info.modifiedTime });
    drive.rememberOpened(info);
  } catch (e) { fail(e); }
}

// ---------- Travail non enregistré retrouvé (onglet fermé, panne…) ----------

store.get('pending').then((pending) => {
  if (!pending?.unsaved) return;
  $('recovery-text').textContent = '« ' + pending.name + ' »' + (pending.savedAt ? ', copie de secours du ' + new Date(pending.savedAt).toLocaleString('fr-FR', { dateStyle: 'medium', timeStyle: 'short' }) : '') + '.';
  $('recovery').hidden = false;
  $('btn-recover').addEventListener('click', () => {
    sessionStorage.setItem('handoff', '1');
    location.href = pending.driveId ? officeUrl(pending.driveId) : 'office.html';
  });
  $('btn-discard').addEventListener('click', async () => {
    if (!confirm('Supprimer définitivement ce travail non enregistré ?')) return;
    await store.remove('pending');
    $('recovery').hidden = true;
  });
}).catch(() => {});

// ---------- Éditeur ----------

// Choix de l'éditeur : complet (LibreOffice) ou correction rapide (léger).
const modeInputs = [...document.querySelectorAll('input[name="mode"]')];
const defaultMode = window.matchMedia('(min-width: 900px) and (pointer: fine)').matches ? 'full' : 'quick';
const savedMode = localStorage.getItem('editorMode') || defaultMode;
for (const input of modeInputs) {
  input.checked = input.value === savedMode;
  input.addEventListener('change', () => localStorage.setItem('editorMode', input.value));
}
const editorMode = () => modeInputs.find((i) => i.checked)?.value || defaultMode;

async function openDocument(data, meta) {
  if (editorMode() === 'full') {
    await store.set('pending', { ...meta, data, unsaved: false });
    sessionStorage.setItem('handoff', '1');
    location.href = 'office.html';
    return;
  }
  const doc = await OdfDocument.open(data);
  current = { doc, ...meta };
  $('doc-name').textContent = meta.name;
  $('find').value = '';
  home.hidden = true;
  editor.hidden = false;
  $('toast').hidden = true;
  render();
  window.scrollTo(0, 0);
}

function closeDocument() {
  if (current.doc.modifiedCount && !confirm('Des corrections ne sont pas enregistrées. Fermer quand même ?')) return;
  current = null;
  editor.hidden = true;
  home.hidden = false;
  list.replaceChildren();
}
$('btn-close').addEventListener('click', closeDocument);

window.addEventListener('beforeunload', (ev) => {
  if (current?.doc.modifiedCount) ev.preventDefault();
});

function updateStatus() {
  const n = current.doc.modifiedCount;
  $('btn-save').disabled = !n || saving;
  $('btn-save').textContent = saving ? 'Enregistrement…'
    : current.source === 'drive' ? 'Enregistrer dans Drive'
    : current.handle ? 'Enregistrer' : 'Télécharger';
  $('count').textContent = n ? n + (n > 1 ? ' corrections' : ' correction') : '';
}

/** Remplit un bloc de paragraphe (mode lecture), en surlignant le mot cherché. */
function fillView(div, para, needle) {
  div.replaceChildren();
  if (para.tags.length) {
    const tags = document.createElement('span');
    tags.className = 'tags';
    tags.textContent = para.tags.join(' · ');
    div.append(tags);
  }
  let buffer = '';
  const flush = () => {
    if (!buffer) return;
    if (needle) {
      const lower = buffer.toLowerCase();
      let from = 0, at;
      while ((at = lower.indexOf(needle, from)) !== -1) {
        div.append(buffer.slice(from, at));
        const mark = document.createElement('mark');
        mark.textContent = buffer.slice(at, at + needle.length);
        div.append(mark);
        from = at + needle.length;
      }
      div.append(buffer.slice(from));
    } else div.append(buffer);
    buffer = '';
  };
  for (const item of para.items) {
    if (item.opaque) {
      flush();
      const span = document.createElement('span');
      span.className = 'opaque';
      span.textContent = item.opaque;
      span.title = 'Élément non modifiable ici (note, image ou champ automatique)';
      div.append(span);
    } else buffer += item.ch === '\t' ? '\t' : item.ch;
  }
  flush();
  div.classList.toggle('modified', para.modified);
}

function startEditing(div, para) {
  if (div.classList.contains('editing')) return;
  div.classList.add('editing');
  const area = document.createElement('textarea');
  area.value = para.text;
  area.rows = 1;
  area.spellcheck = true;
  area.lang = 'fr';
  const fit = () => { area.style.height = 'auto'; area.style.height = area.scrollHeight + 'px'; };

  const hint = document.createElement('div');
  hint.className = 'hint';
  const help = document.createElement('span');
  help.textContent = 'Entrée : valider · Échap : annuler';
  const spacer = document.createElement('span');
  spacer.className = 'spacer';
  const cancel = document.createElement('button');
  cancel.textContent = 'Annuler';
  const reset = document.createElement('button');
  reset.textContent = 'Rétablir l’original';
  reset.hidden = !para.modified;
  const ok = document.createElement('button');
  ok.textContent = 'OK';
  ok.className = 'primary';
  hint.append(help, spacer, reset, cancel, ok);

  let done = false;
  const finish = (text) => {
    if (done) return;
    done = true;
    try { if (text !== null) para.setText(text); }
    catch (e) { fail(e); }
    div.classList.remove('editing');
    fillView(div, para, $('find').value.trim().toLowerCase());
    updateStatus();
  };
  // pointerdown plutôt que click : évite que la perte de focus du champ valide avant le bouton.
  const press = (button, action) => button.addEventListener('pointerdown', (ev) => { ev.preventDefault(); action(); });
  press(cancel, () => finish(null));
  press(reset, () => finish(para.original));
  press(ok, () => finish(area.value));
  area.addEventListener('input', fit);
  area.addEventListener('blur', () => finish(area.value));
  area.addEventListener('keydown', (ev) => {
    if (ev.key === 'Escape') { ev.preventDefault(); finish(null); }
    else if (ev.key === 'Enter' && !ev.shiftKey && !ev.isComposing) { ev.preventDefault(); finish(area.value); }
  });

  div.replaceChildren(area, hint);
  fit();
  area.focus();
}

function render() {
  const needle = $('find').value.trim().toLowerCase();
  const nodes = [];
  let group = null, shown = 0;
  for (const para of current.doc.paragraphs) {
    if (needle && !para.text.toLowerCase().includes(needle)) continue;
    if (para.group !== group) {
      group = para.group;
      if (group) {
        const h = document.createElement('div');
        h.className = 'group';
        h.textContent = group;
        nodes.push(h);
      }
    }
    const div = document.createElement('div');
    div.className = 'para' + (para.kind === 'h' ? ' h h' + Math.min(para.level, 3) : '');
    fillView(div, para, needle);
    div.addEventListener('click', () => startEditing(div, para));
    nodes.push(div);
    shown++;
  }
  if (!shown) {
    const empty = document.createElement('p');
    empty.className = 'empty';
    empty.textContent = needle ? 'Aucun paragraphe ne contient ce texte.' : 'Ce document ne contient pas de texte.';
    nodes.push(empty);
  }
  list.replaceChildren(...nodes);
  updateStatus();
}

let findTimer;
$('find').addEventListener('input', () => {
  clearTimeout(findTimer);
  findTimer = setTimeout(render, 200);
});

// ---------- Enregistrement ----------

function downloadBlob(blob, name) {
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 10000);
}

$('btn-save').addEventListener('click', async () => {
  if (saving) return;
  saving = true;
  updateStatus();
  try {
    const { doc } = current;
    // La connexion Google doit être lancée directement par le clic (ouverture d'un onglet).
    if (current.source === 'drive' && !drive.isConnected()) {
      toast('Connexion à Google dans un nouvel onglet…');
      await drive.connectInNewTab();
    }
    const blob = await doc.save();
    if (current.source === 'drive') {
      const now = await drive.meta(current.driveId);
      if (current.rev && (now.headRevisionId || now.modifiedTime) !== current.rev
        && !confirm('Ce document a été modifié ailleurs depuis son ouverture. Remplacer quand même la version de Drive par la vôtre ?')) return;
      const info = await drive.upload(current.driveId, blob);
      current.rev = info.headRevisionId || info.modifiedTime;
      toast('Enregistré dans Google Drive.');
    } else if (current.handle) {
      const writable = await current.handle.createWritable();
      await writable.write(blob);
      await writable.close();
      toast('Fichier enregistré.');
    } else {
      downloadBlob(blob, current.name);
      toast('Fichier corrigé téléchargé.');
    }
    // Les corrections enregistrées deviennent le nouvel état de référence.
    for (const p of doc.paragraphs) { p.original = p.text; p.modified = false; }
    render();
  } catch (e) { fail(e); }
  finally { saving = false; if (current) updateStatus(); }
});

// Accès direct pour les tests automatisés.
window.retoucheOdf = { OdfDocument, MIME_TYPES, get current() { return current; } };
