// Accès à Google Drive depuis le navigateur (aucun serveur).
//
// La connexion se fait par redirection vers Google puis retour sur la page
// d'accueil (et non par fenêtre surgissante) : l'éditeur complet exige une page
// « isolée » (en-têtes COOP/COEP) dans laquelle les fenêtres surgissantes de
// connexion ne peuvent pas communiquer avec la page.

import { MIME_TYPES } from './odf.js';

const SCOPE = 'https://www.googleapis.com/auth/drive';
const API = 'https://www.googleapis.com/drive/v3/files';
const UPLOAD = 'https://www.googleapis.com/upload/drive/v3/files';
const TOKEN_KEY = 'driveToken', STATE_KEY = 'driveAuthState';

function stored() {
  try {
    const t = JSON.parse(localStorage.getItem(TOKEN_KEY));
    return t && Date.now() < t.expiry ? t.token : null;
  } catch { return null; }
}

export const isConnected = () => !!stored();
// Identifiant de l'application auprès de Google. Ce n'est pas un secret : il n'est accepté que
// depuis l'adresse du site déclarée dans la console Google. Une copie du site hébergée ailleurs
// doit utiliser le sien (réglages avancés de l'accueil).
const DEFAULT_CLIENT_ID = '621477534030-09tlg65pobie8c5hokq33hpasi7cvnf9.apps.googleusercontent.com';
export const clientId = () => (localStorage.getItem('googleClientId') || '').trim() || DEFAULT_CLIENT_ID;

// Autorisation supplémentaire : inscrit l'application dans le menu « Ouvrir avec » du Drive de la personne.
const INSTALL_SCOPE = 'https://www.googleapis.com/auth/drive.install';

function authUrl(mode, install = false) {
  const state = mode + ':' + crypto.randomUUID();
  localStorage.setItem(STATE_KEY, state);
  const params = new URLSearchParams({
    client_id: clientId(),
    redirect_uri: new URL('./', location.href).href.split(/[?#]/)[0],
    response_type: 'token',
    scope: install ? SCOPE + ' ' + INSTALL_SCOPE : SCOPE,
    state,
    include_granted_scopes: 'true',
  });
  return 'https://accounts.google.com/o/oauth2/v2/auth?' + params;
}

/** Quitte la page pour se connecter ; Google renvoie ensuite sur la page d'accueil. */
export function connectByRedirect(returnTo = '') {
  if (returnTo) localStorage.setItem('driveReturnTo', returnTo); else localStorage.removeItem('driveReturnTo');
  location.href = authUrl('page');
}

/** Connexion qui ajoute aussi l'application au menu « Ouvrir avec » de Google Drive. */
export function installInDrive() {
  localStorage.removeItem('driveReturnTo');
  location.href = authUrl('page', true);
}

/** Adresse à rouvrir après la connexion (lien direct vers un document), le cas échéant. */
export function takeReturnTo() {
  const url = localStorage.getItem('driveReturnTo');
  localStorage.removeItem('driveReturnTo');
  return url;
}

/** Se connecte dans un nouvel onglet sans quitter la page (document ouvert).
 *  À appeler directement depuis un clic, sinon le navigateur bloque l'onglet. */
export function connectInNewTab() {
  if (isConnected()) return Promise.resolve();
  window.open(authUrl('tab'), '_blank');
  return new Promise((resolve, reject) => {
    const started = Date.now();
    const timer = setInterval(() => {
      if (isConnected()) { clearInterval(timer); resolve(); }
      else if (Date.now() - started > 180000) { clearInterval(timer); reject(new Error('Connexion Google non aboutie.')); }
    }, 500);
  });
}

/** À appeler au chargement de la page d'accueil : récupère le jeton renvoyé par Google.
 *  Renvoie 'page', 'tab' ou null (pas de retour de connexion). */
export function consumeRedirect() {
  if (!location.hash.includes('state=')) return null;
  const params = new URLSearchParams(location.hash.slice(1));
  const state = params.get('state');
  history.replaceState(null, '', location.pathname + location.search);
  if (!state || state !== localStorage.getItem(STATE_KEY)) return null;
  localStorage.removeItem(STATE_KEY);
  const mode = state.split(':')[0];
  if (params.get('error')) throw Object.assign(new Error('Connexion Google refusée : ' + params.get('error')), { mode });
  const token = params.get('access_token');
  if (!token) return null;
  const expiry = Date.now() + (Number(params.get('expires_in') || 3600) - 60) * 1000;
  localStorage.setItem(TOKEN_KEY, JSON.stringify({ token, expiry }));
  return mode;
}

async function call(url, init = {}) {
  const token = stored();
  if (!token) throw Object.assign(new Error('Session Google expirée : reconnectez-vous.'), { expired: true });
  const res = await fetch(url, { ...init, headers: { ...init.headers, Authorization: 'Bearer ' + token } });
  if (res.status === 401) { localStorage.removeItem(TOKEN_KEY); throw Object.assign(new Error('Session Google expirée : reconnectez-vous.'), { expired: true }); }
  if (!res.ok) {
    let msg = res.status + ' ' + res.statusText;
    try { msg = (await res.json()).error.message || msg; } catch { /* pas de détail */ }
    throw new Error('Google Drive : ' + msg);
  }
  return res;
}

/** Types de documents proposés dans le navigateur de fichiers. */
export const DOC_MIMES = { ...MIME_TYPES, ods: 'application/vnd.oasis.opendocument.spreadsheet' };
const FOLDER = 'application/vnd.google-apps.folder';
const SHORTCUT = 'application/vnd.google-apps.shortcut';
const FIELDS = 'id,name,mimeType,modifiedTime,starred,parents,headRevisionId,driveId,shortcutDetails';
const quote = (text) => "'" + String(text).replace(/\\/g, '\\\\').replace(/'/g, "\\'") + "'";
const DOCS = '(' + Object.values(DOC_MIMES).map((m) => `mimeType='${m}'`).join(' or ') + ')';
const ALL_DRIVES = { supportsAllDrives: 'true', includeItemsFromAllDrives: 'true' };

export const isFolder = (file) => file.mimeType === FOLDER;

/** Un raccourci Drive se comporte comme l'élément qu'il désigne. */
function resolve(file) {
  if (file.mimeType !== SHORTCUT || !file.shortcutDetails) return file;
  return { ...file, id: file.shortcutDetails.targetId, mimeType: file.shortcutDetails.targetMimeType };
}

async function query(q, orderBy, extra = {}, limit = 1000) {
  const files = [];
  let pageToken = '';
  do {
    const params = new URLSearchParams({ q, orderBy, pageSize: String(Math.min(limit, 200)), fields: `nextPageToken,files(${FIELDS})`, ...ALL_DRIVES, ...extra });
    if (pageToken) params.set('pageToken', pageToken);
    const page = await (await call(API + '?' + params)).json();
    files.push(...page.files);
    pageToken = page.nextPageToken || '';
  } while (pageToken && files.length < limit);
  const known = new Set(Object.values(DOC_MIMES));
  return files.map(resolve).filter((f) => f.mimeType === FOLDER || known.has(f.mimeType));
}

const visible = `(mimeType='${FOLDER}' or mimeType='${SHORTCUT}' or ${DOCS}) and trashed=false`;

/** Contenu d'un dossier : sous-dossiers et documents ODF. */
export const listFolder = (id) => query(`${quote(id)} in parents and ${visible}`, 'folder,name_natural');

/** Vues transversales : partagés avec moi, favoris, récents. */
export const listShared = () => query(`sharedWithMe=true and ${visible}`, 'folder,name_natural');
export const listStarred = () => query(`starred=true and ${visible}`, 'folder,name_natural');
export const listRecent = () => query(`${DOCS} and trashed=false`, 'modifiedTime desc', {}, 40);

/** Recherche par nom dans tout le Drive (dossiers et documents). */
export const search = (text) => query(`name contains ${quote(text.trim())} and ${visible}`, 'folder,modifiedTime desc', {}, 60);

/** Drives partagés (espaces d'équipe). */
export async function listSharedDrives() {
  const res = await (await call('https://www.googleapis.com/drive/v3/drives?pageSize=100&fields=drives(id,name)')).json();
  return (res.drives || []).map((d) => ({ id: d.id, name: d.name, mimeType: FOLDER }));
}

/** Compatibilité : documents ODF les plus récents, filtrés par nom. */
export const list = (text = '') => (text.trim() ? search(text) : listRecent());

export async function meta(id) {
  return (await call(`${API}/${encodeURIComponent(id)}?fields=${FIELDS}&supportsAllDrives=true`)).json();
}

export async function download(id) {
  return (await call(`${API}/${encodeURIComponent(id)}?alt=media&supportsAllDrives=true`)).arrayBuffer();
}

/** Remplace le contenu du fichier (Drive conserve l'ancienne version dans l'historique).
 *  Rend les informations du fichier après l'envoi (dont sa nouvelle révision). */
export async function upload(id, blob) {
  return (await call(`${UPLOAD}/${encodeURIComponent(id)}?uploadType=media&supportsAllDrives=true&fields=${FIELDS}`, {
    method: 'PATCH',
    headers: { 'Content-Type': blob.type || 'application/octet-stream' },
    body: blob,
  })).json();
}

/** Versions du fichier conservées par Drive, de la plus récente à la plus ancienne. */
export async function revisions(id) {
  const params = new URLSearchParams({ pageSize: '200', fields: 'revisions(id,modifiedTime,size,keepForever,lastModifyingUser(displayName))' });
  const list = (await (await call(`${API}/${encodeURIComponent(id)}/revisions?${params}`)).json()).revisions || [];
  return list.sort((a, b) => (b.modifiedTime || '').localeCompare(a.modifiedTime || ''));
}

/** Contenu d'une ancienne version. */
export async function downloadRevision(id, revisionId) {
  return (await call(`${API}/${encodeURIComponent(id)}/revisions/${encodeURIComponent(revisionId)}?alt=media`)).arrayBuffer();
}

/** Change le nom du fichier (son contenu et son historique ne bougent pas). */
export async function rename(id, name) {
  return (await call(`${API}/${encodeURIComponent(id)}?supportsAllDrives=true&fields=${FIELDS}`, {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json; charset=UTF-8' },
    body: JSON.stringify({ name }),
  })).json();
}

/** Crée un fichier dans un dossier (ou à la racine de Mon Drive). */
export async function create(name, parentId, blob) {
  const boundary = 'retouche' + crypto.randomUUID();
  const info = { name, mimeType: blob.type || 'application/octet-stream', ...(parentId ? { parents: [parentId] } : {}) };
  const body = new Blob([
    `--${boundary}\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n${JSON.stringify(info)}\r\n`,
    `--${boundary}\r\nContent-Type: ${info.mimeType}\r\n\r\n`, blob, `\r\n--${boundary}--`,
  ]);
  return (await call(`${UPLOAD}?uploadType=multipart&supportsAllDrives=true&fields=${FIELDS}`, {
    method: 'POST',
    headers: { 'Content-Type': 'multipart/related; boundary=' + boundary },
    body,
  })).json();
}

/** Crée le fichier, ou remplace celui qui porte déjà ce nom dans le dossier. */
export async function createOrReplace(name, parentId, blob) {
  const where = parentId ? `${quote(parentId)} in parents and ` : '';
  const params = new URLSearchParams({ q: `${where}name=${quote(name)} and trashed=false`, fields: 'files(id)', ...ALL_DRIVES });
  const existing = (await (await call(API + '?' + params)).json()).files[0];
  return existing ? upload(existing.id, blob) : create(name, parentId, blob);
}

// ---------- Dossier de polices ----------

export const FONT_FOLDER = 'Polices Retouche ODF';

async function namedFolder(name, createIfMissing) {
  const params = new URLSearchParams({ q: `name=${quote(name)} and mimeType='${FOLDER}' and trashed=false`, fields: 'files(id)', ...ALL_DRIVES });
  const found = (await (await call(API + '?' + params)).json()).files[0];
  if (found || !createIfMissing) return found ? found.id : null;
  const res = await call(`${API}?fields=id`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ name, mimeType: FOLDER }),
  });
  return (await res.json()).id;
}

/** Fichiers de police (.ttf, .otf, .ttc) du dossier « Polices Retouche ODF », où qu'il soit rangé. */
export async function listFontFiles() {
  const folder = await namedFolder(FONT_FOLDER, false);
  if (!folder) return [];
  const params = new URLSearchParams({ q: `${quote(folder)} in parents and trashed=false`, pageSize: '200', fields: 'files(id,name,modifiedTime,size)', ...ALL_DRIVES });
  const files = (await (await call(API + '?' + params)).json()).files;
  return files.filter((f) => /\.(ttf|otf|ttc)$/i.test(f.name));
}

/** Dépose une police dans le dossier de polices (créé au besoin). */
export async function uploadFont(name, data) {
  const folder = await namedFolder(FONT_FOLDER, true);
  return createOrReplace(name, folder, new Blob([data], { type: 'font/ttf' }));
}

// ---------- Dossier de modèles ----------

export const TEMPLATE_FOLDER = 'Modèles Retouche ODF';

/** Documents du dossier « Modèles Retouche ODF », où qu'il soit rangé. */
export async function listTemplates() {
  const folder = await namedFolder(TEMPLATE_FOLDER, false);
  return folder ? (await listFolder(folder)).filter((f) => !isFolder(f)) : null;
}
