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
export const clientId = () => (localStorage.getItem('googleClientId') || '').trim();

function authUrl(mode) {
  const state = mode + ':' + crypto.randomUUID();
  localStorage.setItem(STATE_KEY, state);
  const params = new URLSearchParams({
    client_id: clientId(),
    redirect_uri: new URL('./', location.href).href.split(/[?#]/)[0],
    response_type: 'token',
    scope: SCOPE,
    state,
    include_granted_scopes: 'true',
  });
  return 'https://accounts.google.com/o/oauth2/v2/auth?' + params;
}

/** Quitte la page pour se connecter ; Google renvoie ensuite sur la page d'accueil. */
export function connectByRedirect() { location.href = authUrl('page'); }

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
  if (!token) throw new Error('Session Google expirée : reconnectez-vous.');
  const res = await fetch(url, { ...init, headers: { ...init.headers, Authorization: 'Bearer ' + token } });
  if (res.status === 401) { localStorage.removeItem(TOKEN_KEY); throw new Error('Session Google expirée : reconnectez-vous.'); }
  if (!res.ok) {
    let msg = res.status + ' ' + res.statusText;
    try { msg = (await res.json()).error.message || msg; } catch { /* pas de détail */ }
    throw new Error('Google Drive : ' + msg);
  }
  return res;
}

/** Liste les documents ODF, les plus récemment modifiés d'abord. */
export async function list(search = '') {
  const mimes = Object.values(MIME_TYPES).map((m) => `mimeType='${m}'`).join(' or ');
  let q = `(${mimes}) and trashed=false`;
  if (search.trim()) q += ` and name contains '${search.trim().replace(/\\/g, '\\\\').replace(/'/g, "\\'")}'`;
  const params = new URLSearchParams({
    q,
    orderBy: 'modifiedTime desc',
    pageSize: '50',
    fields: 'files(id,name,mimeType,modifiedTime)',
    supportsAllDrives: 'true',
    includeItemsFromAllDrives: 'true',
  });
  return (await (await call(API + '?' + params)).json()).files;
}

export async function download(id) {
  return (await call(`${API}/${encodeURIComponent(id)}?alt=media&supportsAllDrives=true`)).arrayBuffer();
}

/** Remplace le contenu du fichier (Drive conserve l'ancienne version dans l'historique). */
export async function upload(id, blob) {
  await call(`${UPLOAD}/${encodeURIComponent(id)}?uploadType=media&supportsAllDrives=true`, {
    method: 'PATCH',
    headers: { 'Content-Type': blob.type || 'application/octet-stream' },
    body: blob,
  });
}
