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

// ---------- Accueil ----------

for (const el of document.querySelectorAll('[data-icon]')) el.insertAdjacentHTML('afterbegin', ICONS[el.dataset.icon]);

const KINDS = {
  odt: { label: 'Texte', app: 'LibreOffice Writer', icon: 'doc' },
  odg: { label: 'Dessin', app: 'LibreOffice Draw', icon: 'drawing' },
  ods: { label: 'Classeur', app: 'LibreOffice Calc', icon: 'sheet' },
  odp: { label: 'Présentation', app: 'LibreOffice Impress', icon: 'slides' },
};
const ODF_FILE = /\.(odt|ods|odg|odp|ott|otg|otp)$/i;
const MIME_EXT = Object.fromEntries(Object.entries(drive.DOC_MIMES).map(([ext, mime]) => [mime, ext]));
const extOf = (item) => MIME_EXT[item.mimeType] || (/\.(\w+)$/.exec(item.name || '')?.[1] || 'odt').toLowerCase().replace(/^ot(.)$/, 'od$1');
const shortDate = (time) => new Date(time).toLocaleDateString('fr-FR', { day: 'numeric', month: 'short', year: 'numeric' });
const canBrowseLocal = 'showDirectoryPicker' in window;

function kindBadge(ext, small = false) {
  const span = document.createElement('span');
  span.className = `kind k-${ext}` + (small ? ' small' : '');
  span.innerHTML = ICONS[ext === 'folder' ? 'folder' : ext === 'tpl' ? 'template' : KINDS[ext]?.icon || 'doc'];
  return span;
}

async function allowed(handle, write = false) {
  const options = { mode: write ? 'readwrite' : 'read' };
  if (await handle.queryPermission(options) === 'granted') return true;
  try { return await handle.requestPermission(options) === 'granted'; } catch { return false; }
}

// --- Emplacements et navigation (avec précédent / suivant) ---

const DRIVE_VIEWS = { root: ['Mon Drive', 'drive'], shared: ['Partagés avec moi', 'people'], drives: ['Drives partagés', 'people'], starred: ['Favoris', 'star'], recent: ['Récents', 'clock'] };
let folders = [];                       // dossiers de l'ordinateur ajoutés
let place = { kind: 'home' };           // emplacement affiché
const trail = [];                       // historique de navigation de la session
let trailAt = -1;
let listing = 0;
$('drive-sort').value = localStorage.getItem('driveSort') || 'name';

const samePlace = (a, b) => JSON.stringify(a) === JSON.stringify(b);
const placeName = (p) => (p.kind === 'drive' ? DRIVE_VIEWS[p.view][0] : p.kind === 'local' ? folders.find((f) => f.key === p.key)?.name || 'Dossier' : 'Accueil');

function renderPlaces() {
  const nodes = [];
  const add = (label, icon, target, attrs = {}) => {
    const b = document.createElement('button');
    b.innerHTML = ICONS[icon] + '<span></span>';
    b.querySelector('span').textContent = label;
    for (const [k, v] of Object.entries(attrs)) b.setAttribute(k, v);
    if (typeof target === 'function') b.addEventListener('click', target);
    else {
      b.classList.toggle('on', !$('drive-search').value.trim() && place.kind === target.kind && place.view === target.view && place.key === target.key);
      b.addEventListener('click', () => go(target));
    }
    nodes.push(b);
  };
  const heading = (text) => { const h = document.createElement('h3'); h.textContent = text; nodes.push(h); };
  add('Accueil', 'home', { kind: 'home' }, { 'data-view': 'home' });
  heading('Cet ordinateur');
  for (const f of folders) add(f.name, 'folder', { kind: 'local', key: f.key, path: [] }, { 'data-folder': f.name });
  if (canBrowseLocal) add('Ajouter un dossier…', 'folderPlus', addFolder, { id: 'btn-add-folder' });
  add('Ouvrir un fichier…', 'computer', pickLocalFile, { id: 'btn-local' });
  heading('Google Drive');
  if (drive.isConnected()) for (const [view, [label, icon]] of Object.entries(DRIVE_VIEWS)) add(label, icon, { kind: 'drive', view, path: [] }, { 'data-view': view });
  $('places').replaceChildren(...nodes);
  $('drive-state').textContent = drive.isConnected() ? 'Google Drive connecté' : drive.clientId() ? 'Google Drive non connecté' : 'Google Drive non configuré';
  $('btn-drive').hidden = drive.isConnected();
}

function go(target, record = true) {
  place = target;
  if (record && !samePlace(trail[trailAt], target)) { trail.splice(trailAt + 1); trail.push(target); trailAt = trail.length - 1; }
  // On retrouvera cet emplacement à la prochaine visite.
  localStorage.setItem('lastPlace', JSON.stringify(target));
  $('drive-search').value = '';
  return refresh();
}
$('nav-back').addEventListener('click', () => { if (trailAt > 0) go(trail[--trailAt], false); });
$('nav-forward').addEventListener('click', () => { if (trailAt < trail.length - 1) go(trail[++trailAt], false); });

function renderPath() {
  const crumbs = [{ name: placeName(place), depth: 0 }, ...(place.path || []).map((p, i) => ({ name: p.name ?? p, depth: i + 1 }))];
  $('drive-path').replaceChildren(...crumbs.flatMap((c, i) => {
    const b = document.createElement('button');
    b.textContent = c.name;
    if (i < crumbs.length - 1) b.addEventListener('click', () => go({ ...place, path: place.path.slice(0, c.depth) }));
    const sep = document.createElement('span');
    sep.className = 'sep'; sep.textContent = '›';
    return i ? [sep, b] : [b];
  }));
}

function fileRow(item, onClick) {
  const li = document.createElement('li'), b = document.createElement('button');
  li.className = item.folder ? 'folder' : 'file';
  const name = document.createElement('span'), date = document.createElement('span'), type = document.createElement('span');
  const text = document.createElement('span');
  text.className = 'label'; text.textContent = item.name;
  name.className = 'name'; name.append(kindBadge(item.folder ? 'folder' : extOf(item), true), text);
  date.className = 'date'; date.textContent = !item.folder && item.modifiedTime ? shortDate(item.modifiedTime) : '';
  type.className = 'type'; type.textContent = item.folder ? 'Dossier' : (KINDS[extOf(item)]?.label || 'Document') + (item.where ? ' · ' + item.where : '');
  b.append(name, date, type);
  b.addEventListener('click', onClick);
  li.append(b);
  return li;
}

async function localDir(target) {
  const folder = folders.find((f) => f.key === target.key);
  if (!folder) throw new Error("Ce dossier n'est plus dans la liste.");
  let dir = folder.handle;
  for (const name of target.path) dir = await dir.getDirectoryHandle(name);
  return dir;
}

async function listLocal(dir) {
  const items = [];
  for await (const [name, handle] of dir.entries()) {
    if (name.startsWith('.') || name.startsWith('~')) continue;
    if (handle.kind === 'directory') items.push({ source: 'local', folder: true, name, handle });
    else if (ODF_FILE.test(name)) items.push({ source: 'local', name, handle, modifiedTime: new Date((await handle.getFile()).lastModified).toISOString() });
  }
  return items;
}

/** Cherche par nom dans les dossiers de l'ordinateur déjà autorisés. */
async function searchLocal(text) {
  const needle = text.toLowerCase(), found = [];
  let budget = 3000;
  const walk = async (dir, depth) => {
    for await (const [name, handle] of dir.entries()) {
      if (--budget < 0 || name.startsWith('.')) continue;
      if (handle.kind === 'directory') { if (depth < 6) await walk(handle, depth + 1); }
      else if (ODF_FILE.test(name) && name.toLowerCase().includes(needle)) found.push({ source: 'local', name, handle, where: 'ordinateur', modifiedTime: new Date((await handle.getFile()).lastModified).toISOString() });
    }
  };
  for (const f of folders) if (await f.handle.queryPermission({ mode: 'read' }) === 'granted') await walk(f.handle, 0);
  return found;
}

async function refresh() {
  const text = $('drive-search').value.trim();
  const turn = ++listing;
  const browsing = !!text || place.kind !== 'home';
  $('view-home').hidden = browsing;
  $('view-browser').hidden = !browsing;
  renderPlaces();
  if (!browsing) return renderHistory();
  const status = $('drive-status'), ul = $('drive-list');
  $('nav-back').disabled = trailAt <= 0;
  $('nav-forward').disabled = trailAt >= trail.length - 1;
  $('drive-path').hidden = !!text;
  $('btn-allow').hidden = true;
  $('btn-forget').hidden = !!text || place.kind !== 'local' || place.path.length > 0;
  $('btn-open-file').hidden = !!text || place.kind !== 'local';
  if (!text) renderPath();
  status.textContent = 'Chargement…';
  try {
    let items;
    if (text) {
      const [remote, local] = await Promise.all([
        drive.isConnected() ? drive.search(text).then((r) => r.map((f) => ({ ...f, where: 'Drive' }))) : [],
        searchLocal(text),
      ]);
      items = [...local, ...remote];
    } else if (place.kind === 'local') {
      const folder = folders.find((f) => f.key === place.key);
      if (folder && await folder.handle.queryPermission({ mode: 'read' }) !== 'granted') {
        // Le navigateur redemande l'autorisation à chaque session : elle doit suivre un clic.
        if (turn !== listing) return;
        ul.replaceChildren();
        status.textContent = 'Le navigateur demande de confirmer l’accès au dossier « ' + folder.name + ' ».';
        $('btn-allow').hidden = false;
        return;
      }
      items = await listLocal(await localDir(place));
    } else {
      const here = place.path.at(-1);
      items = here ? await drive.listFolder(here.id)
        : place.view === 'root' ? await drive.listFolder('root')
        : place.view === 'shared' ? await drive.listShared()
        : place.view === 'drives' ? await drive.listSharedDrives()
        : place.view === 'starred' ? await drive.listStarred()
        : await drive.listRecent();
    }
    if (turn !== listing) return; // une demande plus récente est en cours
    items = items.map((f) => ({ source: 'drive', folder: f.folder ?? drive.isFolder(f), ...f }));
    const byDate = $('drive-sort').value === 'date' || (!text && place.kind === 'drive' && place.view === 'recent' && !place.path.length);
    items.sort((a, b) => b.folder - a.folder || (byDate
      ? (b.modifiedTime || '').localeCompare(a.modifiedTime || '')
      : a.name.localeCompare(b.name, 'fr', { numeric: true, sensitivity: 'base' })));
    ul.replaceChildren(...items.map((item) => fileRow(item, () => {
      if (!item.folder) return item.source === 'drive' ? openFromDrive(item) : openLocalHandle(item.handle);
      if (item.source === 'drive') go({ kind: 'drive', view: text ? 'root' : place.view, path: [...(text ? [] : place.path), { id: item.id, name: item.name }] });
      else go({ ...place, path: [...place.path, item.name] });
    })));
    status.textContent = items.length ? '' : text ? 'Aucun dossier ni document ne porte ce nom.' : 'Aucun dossier ni document LibreOffice ici.';
  } catch (e) {
    if (turn !== listing) return;
    status.textContent = '';
    ul.replaceChildren();
    if (e.expired) { status.textContent = 'Session Google expirée.'; return drive.connectByRedirect(); }
    if (place.kind === 'local' && e.name === 'NotFoundError') { status.textContent = 'Ce dossier est introuvable (déplacé ou renommé ?).'; return; }
    fail(e);
  }
}
$('btn-allow').addEventListener('click', async () => {
  const folder = folders.find((f) => f.key === place.key);
  if (folder && await allowed(folder.handle)) refresh();
});
$('btn-forget').addEventListener('click', async () => {
  await store.removeLocalFolder(place.key);
  folders = await store.localFolders();
  go({ kind: 'home' });
});
$('drive-sort').addEventListener('change', () => { localStorage.setItem('driveSort', $('drive-sort').value); refresh(); });
let searchTimer;
$('drive-search').addEventListener('input', () => { clearTimeout(searchTimer); searchTimer = setTimeout(refresh, 350); });

// --- Ordinateur ---

async function addFolder() {
  try {
    const handle = await window.showDirectoryPicker({ mode: 'readwrite' });
    const folder = await store.addLocalFolder(handle);
    folders = await store.localFolders();
    go({ kind: 'local', key: folder.key, path: [] });
  } catch (e) { if (e.name !== 'AbortError') fail(e); }
}

async function openLocalHandle(handle) {
  try {
    if (!await allowed(handle)) throw new Error("Accès au fichier refusé par le navigateur.");
    const file = await handle.getFile();
    await openDocument(await file.arrayBuffer(), { name: file.name, source: 'local', handle });
  } catch (e) { fail(e); }
}

async function pickLocalFile() {
  if (!('showOpenFilePicker' in window)) return $('file-input').click();
  try {
    const [handle] = await window.showOpenFilePicker({
      types: [{ description: 'Documents OpenDocument', accept: { 'application/vnd.oasis.opendocument.text': ['.odt', '.ott'], 'application/vnd.oasis.opendocument.graphics': ['.odg', '.otg'], 'application/vnd.oasis.opendocument.presentation': ['.odp', '.otp'], 'application/vnd.oasis.opendocument.spreadsheet': ['.ods'] } }],
    });
    await openLocalHandle(handle);
  } catch (e) { if (e.name !== 'AbortError') fail(e); }
}
$('btn-open-file').addEventListener('click', pickLocalFile);

$('file-input').addEventListener('change', async (ev) => {
  const file = ev.target.files[0];
  ev.target.value = '';
  if (!file) return;
  try { await openDocument(await file.arrayBuffer(), { name: file.name, source: 'local' }); }
  catch (e) { fail(e); }
});

// --- Google Drive ---

const clientIdInput = $('client-id');
clientIdInput.value = localStorage.getItem('googleClientId') || '';
clientIdInput.addEventListener('change', () => { localStorage.setItem('googleClientId', clientIdInput.value.trim()); renderPlaces(); });

$('btn-drive').addEventListener('click', () => {
  if (!drive.clientId()) {
    $('settings').open = true;
    clientIdInput.focus();
    return fail(new Error("Renseignez d'abord l'identifiant client Google dans les réglages."));
  }
  drive.connectByRedirect();
});

const officeUrl = (id) => 'office.html?drive=' + encodeURIComponent(id);

async function openFromDrive(file) {
  try {
    if (editorMode() !== 'quick') {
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
  } catch (e) { fail(e); }
}

// --- Nouveau document ---

/** Où enregistrer un nouveau document : le dossier affiché, sinon la racine du Drive. */
async function newTarget() {
  if (place.kind === 'local') { try { return { kind: 'local', dir: await localDir(place) }; } catch { /* dossier indisponible */ } }
  if (place.kind === 'drive' && place.path.length) return { kind: 'drive', parent: place.path.at(-1).id };
  return drive.isConnected() ? { kind: 'drive', parent: '' } : null;
}

// Sans isolation de la page (téléphone), LibreOffice ne peut pas tourner : pas de création possible.
const canRunOffice = () => window.crossOriginIsolated !== false;
const NEEDS_COMPUTER = "Créer un document demande l'éditeur complet, qui ne fonctionne pas sur cet appareil : utilisez un ordinateur. Ici, vous pouvez corriger un document existant en « Correction rapide ».";

async function newDocument(ext, template = null) {
  if (!canRunOffice()) return toast(NEEDS_COMPUTER, true);
  try {
    const data = template ? await drive.download(template.id) : null;
    const name = template ? template.name.replace(/\.ot(\w)$/i, '.od$1') : 'Sans titre.' + ext;
    await store.set('pending', { name, source: 'new', target: await newTarget(), data, unsaved: false });
    sessionStorage.setItem('handoff', '1');
    location.href = 'office.html';
  } catch (e) { fail(e); }
}

async function chooseTemplate() {
  if (!canRunOffice()) return toast(NEEDS_COMPUTER, true);
  const dialog = $('templates-dialog'), list = $('templates-list'), text = $('templates-text');
  list.replaceChildren();
  dialog.showModal();
  if (!drive.isConnected()) { text.textContent = 'Connectez Google Drive pour utiliser vos modèles.'; return; }
  text.textContent = 'Chargement…';
  try {
    const files = await drive.listTemplates();
    text.textContent = files?.length ? 'Le modèle n’est pas modifié : vous travaillez sur une copie.'
      : 'Créez dans votre Drive un dossier nommé « ' + drive.TEMPLATE_FOLDER + ' » (où vous voulez) et déposez-y vos documents modèles : ils apparaîtront ici.';
    list.replaceChildren(...(files || []).map((f) => fileRow({ ...f, source: 'drive' }, () => { dialog.close(); newDocument(extOf(f), f); })));
  } catch (e) { text.textContent = e.message; }
}
$('btn-templates-close').addEventListener('click', () => $('templates-dialog').close());

const NEW_CHOICES = [
  ...Object.entries(KINDS).map(([ext, k]) => ({ ext, title: k.label, sub: k.app, action: () => newDocument(ext) })),
  { ext: 'tpl', title: 'Depuis un modèle', sub: 'dossier « Modèles » du Drive', action: chooseTemplate },
];

function card(ext, title, sub, action, badge = '') {
  const b = document.createElement('button');
  const text = document.createElement('span'), t = document.createElement('span'), s = document.createElement('span');
  text.className = 'text'; t.className = 'title'; s.className = 'sub';
  t.textContent = title; s.textContent = sub;
  if (badge) { const tag = document.createElement('span'); tag.className = `badge k-${badge === 'Drive' ? 'odt' : 'odg'}`; tag.textContent = badge; s.prepend(tag, ' '); }
  text.append(t, s);
  b.append(kindBadge(ext), text);
  b.addEventListener('click', action);
  return b;
}
if (!canRunOffice()) { $('new-cards').classList.add('unavailable'); $('new-cards').insertAdjacentHTML('beforebegin', '<p class="muted">Indisponible sur cet appareil : la création de documents demande un ordinateur.</p>'); }
$('new-cards').replaceChildren(...NEW_CHOICES.map((c) => { const b = card(c.ext, c.title, c.sub, c.action); b.dataset.new = c.ext; return b; }));

// Bouton « Nouveau » : le même choix, en menu.
$('btn-new').addEventListener('click', () => {
  const menu = $('menu');
  if (!menu.hidden) { menu.hidden = true; return; }
  menu.replaceChildren(...NEW_CHOICES.map((c) => {
    const b = document.createElement('button');
    const label = document.createElement('span');
    label.textContent = c.title;
    b.append(kindBadge(c.ext, true), label);
    b.addEventListener('click', () => { menu.hidden = true; c.action(); });
    return b;
  }));
  menu.hidden = false;
  const box = $('btn-new').getBoundingClientRect();
  menu.style.top = box.bottom + 6 + 'px';
  menu.style.left = box.left + 'px';
});
document.addEventListener('pointerdown', (ev) => { if (!ev.target.closest('#menu, #btn-new')) $('menu').hidden = true; }, true);

// --- Historique ---

async function renderHistory() {
  const entries = (await store.history()).slice(0, 8);
  $('recent-empty').hidden = entries.length > 0;
  $('recent-list').replaceChildren(...entries.map((e) => card(extOf(e), e.name, shortDate(e.time), () => (e.source === 'drive' ? openFromDrive(e) : openLocalHandle(e.handle)), e.source === 'drive' ? 'Drive' : 'Ordinateur')));
}

// --- Travail non enregistré retrouvé (onglet fermé, panne…) ---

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

// --- Démarrage : retour de connexion Google, puis dernier emplacement visité ---

async function startHome() {
  folders = await store.localFolders().catch(() => []);
  // Renvoi depuis l'éditeur complet, impossible sur cet appareil : on ouvre le document en correction rapide.
  if (new URLSearchParams(location.search).has('rapide')) {
    history.replaceState(null, '', location.pathname);
    const pending = await store.get('pending').catch(() => null);
    if (pending?.data) {
      modeInputs.find((i) => i.value === 'quick').checked = true;
      applyMode('quick');
      const { data, unsaved, savedAt, ...meta } = pending;
      try { await openDocument(data, meta); await store.remove('pending'); } catch (e) { fail(e); }
    }
  }
  try {
    const mode = drive.consumeRedirect();
    if (mode === 'tab') {
      // Onglet ouvert par l'éditeur uniquement pour se connecter : il a fini son travail.
      window.close();
      toast('Connexion réussie : vous pouvez fermer cet onglet.');
    } else if (mode === 'page') {
      const back = drive.takeReturnTo();
      if (back) return location.replace(back);
      return go({ kind: 'drive', view: 'root', path: [] });
    }
  } catch (e) { fail(e); }
  let last = null;
  try { last = JSON.parse(localStorage.getItem('lastPlace')); } catch { /* aucun */ }
  const valid = last && (last.kind === 'home'
    || (last.kind === 'drive' && DRIVE_VIEWS[last.view] && drive.isConnected())
    || (last.kind === 'local' && folders.some((f) => f.key === last.key)));
  go(valid ? last : { kind: 'home' });
}

// ---------- Éditeur ----------

// Façon d'ouvrir : interface épurée, interface LibreOffice complète, ou correction rapide (légère).
const modeInputs = [...document.querySelectorAll('input[name="mode"]')];
const defaultMode = window.matchMedia('(min-width: 900px) and (pointer: fine)').matches && window.crossOriginIsolated !== false ? 'simple' : 'quick';
let savedMode = localStorage.getItem('editorMode') || defaultMode;
if (savedMode === 'full' && localStorage.getItem('officeFullUi') !== '1') savedMode = 'simple';
const applyMode = (value) => {
  localStorage.setItem('editorMode', value === 'quick' ? 'quick' : 'full');
  if (value !== 'quick') localStorage.setItem('officeFullUi', value === 'full' ? '1' : '0');
};
for (const input of modeInputs) {
  input.checked = input.value === savedMode;
  input.addEventListener('change', () => applyMode(input.value));
}
const editorMode = () => modeInputs.find((i) => i.checked)?.value || defaultMode;

async function openDocument(data, meta) {
  if (editorMode() !== 'quick') {
    applyMode(editorMode());
    await store.set('pending', { ...meta, data, unsaved: false });
    sessionStorage.setItem('handoff', '1');
    location.href = 'office.html';
    return;
  }
  const doc = await OdfDocument.open(data);
  current = { doc, ...meta };
  if (meta.source === 'drive') store.addHistory({ source: 'drive', id: meta.driveId, name: meta.name }).catch(() => {});
  else if (meta.handle) store.addHistory({ source: 'local', name: meta.name, handle: meta.handle }).catch(() => {});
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
  refresh();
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

startHome();
