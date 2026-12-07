// Accès à Google Drive depuis le navigateur (aucun serveur) :
// connexion via Google Identity Services, puis API Drive v3.

import { MIME_TYPES } from './odf.js';

const SCOPE = 'https://www.googleapis.com/auth/drive';
const API = 'https://www.googleapis.com/drive/v3/files';
const UPLOAD = 'https://www.googleapis.com/upload/drive/v3/files';

let token = null;
let tokenExpiry = 0;
let gisLoading = null;

function loadGis() {
  gisLoading ??= new Promise((resolve, reject) => {
    const s = document.createElement('script');
    s.src = 'https://accounts.google.com/gsi/client';
    s.onload = resolve;
    s.onerror = () => { gisLoading = null; reject(new Error('Impossible de charger la connexion Google (hors ligne ?).')); };
    document.head.append(s);
  });
  return gisLoading;
}

export const isConnected = () => !!token && Date.now() < tokenExpiry;

/** À appeler depuis un clic (Google ouvre une fenêtre de connexion). */
export async function connect(clientId) {
  if (isConnected()) return token;
  await loadGis();
  return new Promise((resolve, reject) => {
    const client = google.accounts.oauth2.initTokenClient({
      client_id: clientId,
      scope: SCOPE,
      callback: (r) => {
        if (r.error) return reject(new Error('Connexion Google refusée : ' + (r.error_description || r.error)));
        token = r.access_token;
        tokenExpiry = Date.now() + (Number(r.expires_in) - 60) * 1000;
        resolve(token);
      },
      error_callback: (e) => reject(new Error('Connexion Google interrompue' + (e?.type ? ' (' + e.type + ')' : '') + '.')),
    });
    client.requestAccessToken({ prompt: '' });
  });
}

async function call(url, init = {}) {
  if (!isConnected()) throw new Error('Session Google expirée : reconnectez-vous.');
  const res = await fetch(url, { ...init, headers: { ...init.headers, Authorization: 'Bearer ' + token } });
  if (res.status === 401) { token = null; throw new Error('Session Google expirée : reconnectez-vous.'); }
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
    headers: { 'Content-Type': blob.type },
    body: blob,
  });
}
