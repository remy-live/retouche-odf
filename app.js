import { OdfDocument, MIME_TYPES } from './odf.js';
import * as drive from './drive.js';
import * as store from './store.js';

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
      types: [{ description: 'Documents OpenDocument', accept: { 'application/vnd.oasis.opendocument.text': ['.odt', '.ott'], 'application/vnd.oasis.opendocument.graphics': ['.odg', '.otg'], 'application/vnd.oasis.opendocument.presentation': ['.odp', '.otp'] } }],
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

async function refreshDriveList() {
  const status = $('drive-status'), ul = $('drive-list');
  status.textContent = 'Chargement…';
  try {
    const files = await drive.list($('drive-search').value);
    ul.replaceChildren(...files.map((f) => {
      const li = document.createElement('li'), b = document.createElement('button');
      const name = document.createElement('span'), date = document.createElement('span');
      name.className = 'name'; name.textContent = f.name;
      date.className = 'date'; date.textContent = new Date(f.modifiedTime).toLocaleDateString('fr-FR', { day: 'numeric', month: 'short', year: 'numeric' });
      b.append(name, date);
      b.addEventListener('click', () => openFromDrive(f));
      li.append(b);
      return li;
    }));
    status.textContent = files.length ? '' : 'Aucun document .odt, .odg ou .odp trouvé.';
  } catch (e) { status.textContent = ''; fail(e); }
}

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

// Retour de la connexion Google (redirection).
try {
  const mode = drive.consumeRedirect();
  if (mode === 'tab') {
    // Onglet ouvert par l'éditeur uniquement pour se connecter : il a fini son travail.
    window.close();
    toast('Connexion réussie : vous pouvez fermer cet onglet.');
  } else if (mode === 'page') showDrivePanel();
} catch (e) { fail(e); }

let searchTimer;
$('drive-search').addEventListener('input', () => {
  clearTimeout(searchTimer);
  searchTimer = setTimeout(refreshDriveList, 350);
});

async function openFromDrive(file) {
  try {
    toast('Ouverture de « ' + file.name + ' »…');
    await openDocument(await drive.download(file.id), { name: file.name, source: 'drive', driveId: file.id });
  } catch (e) { fail(e); }
}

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
      await drive.upload(current.driveId, blob);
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
