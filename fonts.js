// Polices : détection de celles qu'un document demande, import de fichiers
// .ttf/.otf, et téléchargement automatique des polices libres (Fontsource,
// qui redistribue notamment tout le catalogue Google Fonts).

/* global JSZip */
import * as store from './store.js';

/** Polices fournies avec LibreOffice WebAssembly. */
export const BUNDLED = new Set([
  'Alef', 'Amiri', 'Amiri Quran', 'Caladea', 'Carlito', 'David CLM', 'David Libre',
  'DejaVu Math TeX Gyre', 'DejaVu Sans', 'DejaVu Sans Condensed', 'DejaVu Sans Light',
  'DejaVu Sans Mono', 'DejaVu Serif', 'DejaVu Serif Condensed', 'Frank Ruehl CLM',
  'Frank Ruhl Hofshi', 'Gentium Basic', 'Gentium Book Basic', 'Liberation Mono',
  'Liberation Sans', 'Liberation Sans Narrow', 'Liberation Serif', 'Linux Biolinum G',
  'Linux Libertine Display G', 'Linux Libertine G', 'Miriam CLM', 'Miriam Libre',
  'Miriam Mono CLM', 'Nachlieli CLM', 'Noto Kufi Arabic', 'Noto Naskh Arabic', 'Noto Sans',
  'Noto Sans Arabic', 'Noto Sans Armenian', 'Noto Sans Georgian', 'Noto Sans Hebrew',
  'Noto Sans Lao', 'Noto Sans Lisu', 'Noto Serif', 'Noto Serif Armenian',
  'Noto Serif Georgian', 'Noto Serif Hebrew', 'Noto Serif Lao', 'OpenSymbol', 'Reem Kufi',
  'Rubik', 'Scheherazade',
].map((n) => n.toLowerCase()));

/** Polices propriétaires que LibreOffice remplace par un équivalent de mêmes dimensions. */
export const EQUIVALENTS = {
  'arial': 'Liberation Sans', 'helvetica': 'Liberation Sans',
  'times new roman': 'Liberation Serif', 'times': 'Liberation Serif',
  'courier new': 'Liberation Mono', 'courier': 'Liberation Mono',
  'arial narrow': 'Liberation Sans Narrow',
  'calibri': 'Carlito', 'cambria': 'Caladea',
  'symbol': 'OpenSymbol', 'starsymbol': 'OpenSymbol',
};

const key = (family) => family.trim().toLowerCase();

/** Lit le nom de famille et le style d'un fichier TrueType / OpenType. */
export function parseFontNames(buffer) {
  const v = new DataView(buffer);
  const tag = (o) => String.fromCharCode(v.getUint8(o), v.getUint8(o + 1), v.getUint8(o + 2), v.getUint8(o + 3));
  let base = 0;
  let magic = tag(0);
  if (magic === 'wOFF' || magic === 'wOF2') throw new Error('Les fichiers .woff ne sont pas acceptés : utilisez la version .ttf ou .otf de la police.');
  if (magic === 'ttcf') { base = v.getUint32(12); magic = tag(base); }
  if (magic !== 'OTTO' && magic !== 'true' && v.getUint32(base) !== 0x00010000) throw new Error("Ce fichier n'est pas une police TrueType ou OpenType.");
  const numTables = v.getUint16(base + 4);
  let nameOffset = -1;
  for (let i = 0; i < numTables; i++) {
    const rec = base + 12 + i * 16;
    if (tag(rec) === 'name') nameOffset = v.getUint32(rec + 8);
  }
  if (nameOffset < 0) throw new Error('Police illisible (table des noms absente).');
  const count = v.getUint16(nameOffset + 2);
  const strings = nameOffset + v.getUint16(nameOffset + 4);
  const names = {};
  for (let i = 0; i < count; i++) {
    const rec = nameOffset + 6 + i * 12;
    const platform = v.getUint16(rec), nameId = v.getUint16(rec + 6);
    const length = v.getUint16(rec + 8), offset = strings + v.getUint16(rec + 10);
    if (![1, 2, 16, 17].includes(nameId)) continue;
    let text = '';
    if (platform === 3 || platform === 0) for (let k = 0; k + 1 < length; k += 2) text += String.fromCharCode(v.getUint16(offset + k));
    else for (let k = 0; k < length; k++) text += String.fromCharCode(v.getUint8(offset + k));
    // Les noms Windows (plateforme 3) priment sur les noms Mac.
    if (!names[nameId] || platform === 3) names[nameId] = text;
  }
  const family = names[1] || names[16];
  if (!family) throw new Error('Police illisible (nom de famille absent).');
  return { family, style: names[2] || names[17] || 'Regular', families: [...new Set([names[1], names[16]].filter(Boolean))] };
}

/** Réécrit le nom de famille et le style d'une police TrueType/OpenType.
 *  Certaines polices téléchargées s'annoncent sous un nom différent de celui
 *  que les documents utilisent (« Josefin Sans Thin » pour « Josefin Sans ») ;
 *  LibreOffice ne les reconnaîtrait pas. */
export function renameFont(buffer, family, style) {
  const src = new DataView(buffer);
  const numTables = src.getUint16(4);
  const tagAt = (o) => String.fromCharCode(src.getUint8(o), src.getUint8(o + 1), src.getUint8(o + 2), src.getUint8(o + 3));
  let nameRec = -1, headRec = -1;
  for (let i = 0; i < numTables; i++) {
    const rec = 12 + i * 16;
    if (tagAt(rec) === 'name') nameRec = rec;
    if (tagAt(rec) === 'head') headRec = rec;
  }
  if (nameRec < 0 || headRec < 0) throw new Error('Police illisible.');

  // Anciens enregistrements, sauf ceux que l'on remplace.
  const oldOffset = src.getUint32(nameRec + 8);
  const oldCount = src.getUint16(oldOffset + 2);
  const oldStrings = oldOffset + src.getUint16(oldOffset + 4);
  const records = [];
  for (let i = 0; i < oldCount; i++) {
    const rec = oldOffset + 6 + i * 12;
    const nameId = src.getUint16(rec + 6);
    if ([1, 2, 4, 6, 16, 17, 21, 22].includes(nameId)) continue;
    const length = src.getUint16(rec + 8), offset = oldStrings + src.getUint16(rec + 10);
    records.push({ platform: src.getUint16(rec), encoding: src.getUint16(rec + 2), language: src.getUint16(rec + 4), nameId, bytes: new Uint8Array(buffer, offset, length).slice() });
  }
  const utf16 = (t) => { const b = new Uint8Array(t.length * 2); for (let i = 0; i < t.length; i++) { b[2 * i] = t.charCodeAt(i) >> 8; b[2 * i + 1] = t.charCodeAt(i) & 255; } return b; };
  const latin = (t) => Uint8Array.from(t, (c) => c.charCodeAt(0) & 255);
  const full = style === 'Regular' ? family : family + ' ' + style;
  const postscript = (family + '-' + style).replace(/[^A-Za-z0-9-]/g, '');
  for (const [nameId, text] of [[1, family], [2, style], [4, full], [6, postscript]]) {
    records.push({ platform: 3, encoding: 1, language: 0x409, nameId, bytes: utf16(text) });
    records.push({ platform: 1, encoding: 0, language: 0, nameId, bytes: latin(text) });
  }
  records.sort((a, b) => a.platform - b.platform || a.encoding - b.encoding || a.language - b.language || a.nameId - b.nameId);

  const header = 6 + records.length * 12;
  const tableLength = header + records.reduce((n, r) => n + r.bytes.length, 0);
  const start = (buffer.byteLength + 3) & ~3;
  const out = new Uint8Array(start + ((tableLength + 3) & ~3));
  out.set(new Uint8Array(buffer));
  const v = new DataView(out.buffer);
  v.setUint16(start, 0);
  v.setUint16(start + 2, records.length);
  v.setUint16(start + 4, header);
  let cursor = 0;
  records.forEach((r, i) => {
    const rec = start + 6 + i * 12;
    v.setUint16(rec, r.platform); v.setUint16(rec + 2, r.encoding); v.setUint16(rec + 4, r.language);
    v.setUint16(rec + 6, r.nameId); v.setUint16(rec + 8, r.bytes.length); v.setUint16(rec + 10, cursor);
    out.set(r.bytes, start + header + cursor);
    cursor += r.bytes.length;
  });
  const sum = (from, length) => { let s = 0; for (let o = from; o < from + ((length + 3) & ~3); o += 4) s = (s + v.getUint32(o)) >>> 0; return s; };
  v.setUint32(nameRec + 4, sum(start, tableLength));
  v.setUint32(nameRec + 8, start);
  v.setUint32(nameRec + 12, tableLength);
  // Somme de contrôle globale (table « head »).
  const head = v.getUint32(headRec + 8);
  v.setUint32(head + 8, 0);
  v.setUint32(head + 8, (0xB1B0AFBA - sum(0, out.length)) >>> 0);
  return out.buffer;
}

const unescapeXml = (s) => s.replace(/&apos;/g, "'").replace(/&quot;/g, '"').replace(/&amp;/g, '&').replace(/^'(.*)'$/, '$1').trim();

/** Polices réellement demandées par le texte d'un document ODF : [{ family, count }]. */
export async function documentFonts(data) {
  const zip = await JSZip.loadAsync(data);
  const read = async (name) => (zip.file(name) ? zip.file(name).async('string') : '');
  const content = await read('content.xml');
  const styles = await read('styles.xml');
  // Déclarations : nom interne (« Now1 ») → famille réelle (« Now »).
  const declared = new Map();
  for (const m of (content + styles).matchAll(/<style:font-face\b[^>]*>/g)) {
    const name = /style:name="([^"]*)"/.exec(m[0]);
    const family = /svg:font-family="([^"]*)"/.exec(m[0]);
    if (name && family) declared.set(unescapeXml(name[1]), unescapeXml(family[1]));
  }
  const counts = new Map();
  const add = (raw, n = 1) => {
    const name = unescapeXml(raw);
    const family = declared.get(name) || name;
    if (family) counts.set(family, (counts.get(family) || 0) + n);
  };
  // Dans content.xml, les styles automatiques correspondent à du texte existant.
  for (const m of content.matchAll(/\s(?:style:font-name|fo:font-family)="([^"]*)"/g)) add(m[1]);
  // Dans styles.xml, on ne retient que la police par défaut des paragraphes.
  const def = /<style:default-style\b[^>]*style:family="paragraph"[\s\S]*?<\/style:default-style>/.exec(styles);
  for (const m of (def ? def[0] : '').matchAll(/\s(?:style:font-name|fo:font-family)="([^"]*)"/g)) add(m[1]);
  return [...counts].map(([family, count]) => ({ family, count })).sort((a, b) => b.count - a.count);
}

export const listImported = () => store.allFonts();

/** État de chaque police du document : bundled | equivalent | imported | missing. */
export function status(docFonts, imported) {
  const have = new Set();
  for (const f of imported) for (const fam of f.families || [f.family]) have.add(key(fam));
  return docFonts.map(({ family, count }) => {
    const k = key(family);
    let state = 'missing', detail = '';
    if (have.has(k)) state = 'imported';
    else if (BUNDLED.has(k)) state = 'bundled';
    else if (EQUIVALENTS[k]) { state = 'equivalent'; detail = EQUIVALENTS[k]; }
    return { family, count, state, detail };
  });
}

/** Enregistre des fichiers de police choisis par l'utilisateur. Renvoie les polices ajoutées. */
export async function importFiles(files) {
  const added = [];
  for (const file of files) {
    const data = await file.arrayBuffer();
    const names = parseFontNames(data);
    const font = { id: 'import-' + file.name, file: file.name, source: 'import', ...names, data };
    await store.putFont(font);
    added.push(font);
  }
  return added;
}

// ---------- Polices installées sur l'ordinateur (Chrome et Edge) ----------

export const canReadComputerFonts = () => 'queryLocalFonts' in window;

/** L'autorisation de lire les polices de l'ordinateur a-t-elle déjà été donnée ? */
export async function computerFontsAllowed() {
  if (!canReadComputerFonts()) return false;
  try { return (await navigator.permissions.query({ name: 'local-fonts' })).state === 'granted'; } catch { return false; }
}

/** Copie dans ce navigateur les polices demandées qui sont installées sur l'ordinateur
 *  (toutes leurs variantes : gras, italique…). La première fois, le navigateur demande l'autorisation :
 *  à appeler depuis un clic. Renvoie les polices ajoutées. */
export async function fetchFromComputer(families) {
  const wanted = new Map(families.map((f) => [key(f), f]));
  const added = [], seen = new Set();
  for (const local of await window.queryLocalFonts()) {
    const asked = wanted.get(key(local.family));
    if (!asked) continue;
    try {
      const data = await (await local.blob()).arrayBuffer();
      const magic = new TextDecoder('latin1').decode(new Uint8Array(data, 0, 4));
      const file = local.postscriptName.replace(/[^\w.-]/g, '_') + (magic === 'ttcf' ? '.ttc' : magic === 'OTTO' ? '.otf' : '.ttf');
      if (seen.has(file)) continue;
      seen.add(file);
      const names = parseFontNames(data);
      const font = { id: 'import-' + file, file, source: 'import', ...names, families: [...new Set([...names.families, asked])], data };
      await store.putFont(font);
      added.push(font);
    } catch (e) { console.warn('Police « ' + local.fullName + ' » illisible :', e); }
  }
  return added;
}

export const removeFont = (id) => store.deleteFont(id);

// ---------- Dossier de polices dans Google Drive ----------

/** Récupère les polices du dossier Drive « Polices Retouche ODF » qui ne sont pas encore
 *  dans ce navigateur, et oublie celles qui en ont été retirées. Renvoie le nombre de polices ajoutées. */
export async function syncFromDrive(drive) {
  const remote = await drive.listFontFiles();
  const local = (await store.allFonts()).filter((f) => f.source === 'drive');
  const wanted = new Map(remote.map((f) => ['drive-' + f.id, f]));
  for (const f of local) if (!wanted.has(f.id)) await store.deleteFont(f.id);
  let added = 0;
  for (const [id, file] of wanted) {
    if (local.some((f) => f.id === id && f.version === file.modifiedTime)) continue;
    try {
      const data = await drive.download(file.id);
      await store.putFont({ id, file: file.name, source: 'drive', version: file.modifiedTime, ...parseFontNames(data), data });
      added++;
    } catch (e) { console.warn('Police « ' + file.name + ' » illisible :', e); }
  }
  return added;
}

/** Dépose dans Drive des polices importées à la main ; elles deviennent des polices « Drive ». */
export async function sendToDrive(drive, imported) {
  for (const font of imported) {
    const info = await drive.uploadFont(font.file, font.data);
    await store.deleteFont(font.id);
    await store.putFont({ ...font, id: 'drive-' + info.id, source: 'drive', version: info.modifiedTime });
  }
}

// ---------- Téléchargement automatique des polices libres ----------

// Un document peut demander une graisse précise comme si c'était une famille (« Josefin Sans Light »).
const WEIGHT_WORDS = [
  ['extra light', 200], ['extralight', 200], ['ultra light', 200], ['semi bold', 600], ['semibold', 600], ['demi bold', 600],
  ['extra bold', 800], ['extrabold', 800], ['thin', 100], ['light', 300], ['regular', 400], ['medium', 500], ['bold', 700], ['black', 900], ['heavy', 900],
];

async function fontsourceMeta(family) {
  const id = key(family).replace(/\s+/g, '-').replace(/[^a-z0-9-]/g, '');
  if (!id) return null;
  try {
    const res = await fetch('https://api.fontsource.org/v1/fonts/' + id);
    if (!res.ok) return null;
    const meta = await res.json();
    return meta.variants && key(meta.family || '') === key(family) ? { id, meta } : null;
  } catch { return null; }
}

/** Tente de récupérer une police libre sur Fontsource (qui redistribue le catalogue Google Fonts).
 *  Renvoie true si elle a été ajoutée. */
export async function fetchFromFontsource(family) {
  let found = await fontsourceMeta(family), only = null;
  if (!found) {
    // « Famille + graisse » : on télécharge cette graisse et on lui donne le nom demandé.
    for (const [word, weight] of WEIGHT_WORDS) {
      if (!key(family).endsWith(' ' + word)) continue;
      found = await fontsourceMeta(family.trim().slice(0, -word.length - 1));
      only = weight;
      break;
    }
    if (!found) return false;
  }
  const { id, meta } = found;
  const subset = meta.subsets?.includes('latin') ? 'latin' : meta.defSubset;
  const weights = only ? (meta.weights?.includes(only) ? [only] : []) : [400, 700].filter((w) => meta.weights?.includes(w));
  if (!weights.length && meta.weights?.length) weights.push(meta.weights[0]);
  let added = 0;
  for (const weight of weights) {
    for (const style of ['normal', 'italic']) {
      const url = meta.variants[weight]?.[style]?.[subset]?.url?.ttf;
      if (!url) continue;
      try {
        const res = await fetch(url);
        if (!res.ok) continue;
        let data = await res.arrayBuffer();
        if (only || !parseFontNames(data).families.some((f) => key(f) === key(family))) {
          const label = (!only && weight >= 600 ? 'Bold' : 'Regular') + (style === 'italic' ? ' Italic' : '');
          data = renameFont(data, only ? family.trim() : meta.family, label.replace(/^Regular Italic$/, 'Italic'));
        }
        const names = parseFontNames(data);
        const slug = key(family).replace(/\s+/g, '-').replace(/[^a-z0-9-]/g, '');
        await store.putFont({ id: `fontsource-${slug}-${weight}-${style}`, file: `${slug}-${weight}-${style}.ttf`, source: 'fontsource', ...names, data });
        added++;
      } catch { /* variante indisponible */ }
    }
  }
  return added > 0;
}
