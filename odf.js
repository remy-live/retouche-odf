// Cœur de l'éditeur : ouvre un fichier ODF (.odt, .odg, .odp), expose ses
// paragraphes, et applique des corrections de texte « chirurgicales » :
// seuls les caractères modifiés changent dans le XML, tout le reste du
// fichier (styles, images, mise en page) est conservé tel quel.

/* global JSZip */

const NS = {
  text: 'urn:oasis:names:tc:opendocument:xmlns:text:1.0',
  office: 'urn:oasis:names:tc:opendocument:xmlns:office:1.0',
  draw: 'urn:oasis:names:tc:opendocument:xmlns:drawing:1.0',
  table: 'urn:oasis:names:tc:opendocument:xmlns:table:1.0',
  style: 'urn:oasis:names:tc:opendocument:xmlns:style:1.0',
  presentation: 'urn:oasis:names:tc:opendocument:xmlns:presentation:1.0',
};

// Éléments en ligne dans lesquels on descend pour trouver du texte éditable.
const INLINE = new Set(['span', 'a', 'meta', 'ruby', 'ruby-base']);

const XML_DECL = '<?xml version="1.0" encoding="UTF-8"?>\n';

export const MIME_TYPES = {
  odt: 'application/vnd.oasis.opendocument.text',
  odg: 'application/vnd.oasis.opendocument.graphics',
  odp: 'application/vnd.oasis.opendocument.presentation',
};

const isText = (el, name) => el.namespaceURI === NS.text && el.localName === name;

/** Découpe un paragraphe en éléments affichables.
 *  Les « atomes » (un par caractère éditable) gardent un lien vers le nœud XML d'origine. */
function scan(paraEl) {
  const items = [];
  const walk = (node) => {
    for (const child of node.childNodes) {
      if (child.nodeType === 3 || child.nodeType === 4) {
        const data = child.data;
        for (let i = 0; i < data.length; i++) {
          const c = data[i];
          items.push({ ch: c === '\n' || c === '\r' || c === '\t' ? ' ' : c, node: child, offset: i });
        }
      } else if (child.nodeType === 1) {
        if (isText(child, 's')) {
          const n = parseInt(child.getAttributeNS(NS.text, 'c') || '1', 10) || 1;
          for (let i = 0; i < n; i++) items.push({ ch: ' ', el: child });
        } else if (isText(child, 'tab')) {
          items.push({ ch: '\t', el: child });
        } else if (isText(child, 'line-break')) {
          items.push({ ch: '\n', el: child });
        } else if (child.namespaceURI === NS.text && INLINE.has(child.localName)) {
          walk(child);
        } else {
          // Élément non éditable (note, image, champ…) : on le signale sans y toucher.
          let label = '';
          if (isText(child, 'note')) label = '※';
          else if (child.namespaceURI === NS.draw) label = '▣';
          else if (!child.getElementsByTagNameNS(NS.text, 'p').length) label = child.textContent;
          if (label) items.push({ opaque: label });
        }
      }
    }
  };
  walk(paraEl);
  return items;
}

function describe(el, partName) {
  const info = { kind: 'p', level: 0, tags: [], group: '' };
  if (isText(el, 'h')) {
    info.kind = 'h';
    info.level = parseInt(el.getAttributeNS(NS.text, 'outline-level') || '1', 10) || 1;
  }
  const tags = new Set();
  for (let a = el.parentNode; a && a.nodeType === 1; a = a.parentNode) {
    const ns = a.namespaceURI, n = a.localName;
    if (ns === NS.text && n === 'tracked-changes') return null; // texte supprimé (suivi des modifications)
    if (ns === NS.table && n === 'table-cell') tags.add('tableau');
    else if (ns === NS.text && n === 'note') tags.add('note');
    else if (ns === NS.text && n === 'list-item') tags.add('liste');
    else if (ns === NS.style && n === 'header') tags.add('en-tête');
    else if (ns === NS.style && n === 'footer') tags.add('pied de page');
    else if (ns === NS.presentation && n === 'notes') tags.add('notes');
    else if (ns === NS.draw && n === 'page') {
      info.group = a.getAttributeNS(NS.draw, 'name') || 'Page';
    } else if (ns === NS.style && n === 'master-page') {
      info.group = 'Page maîtresse « ' + (a.getAttributeNS(NS.style, 'name') || '') + ' »';
    } else if (ns === NS.draw) tags.add('forme');
  }
  if (partName === 'styles.xml' && !info.group && !tags.size) tags.add('styles');
  info.tags = [...tags];
  return info;
}

/** Diff caractère par caractère : renvoie des opérations {start, del, ins} sur l'ancien texte. */
export function diff(a, b) {
  let p = 0;
  const min = Math.min(a.length, b.length);
  while (p < min && a[p] === b[p]) p++;
  let s = 0;
  while (s < min - p && a[a.length - 1 - s] === b[b.length - 1 - s]) s++;
  const am = a.slice(p, a.length - s), bm = b.slice(p, b.length - s);
  if (!am.length && !bm.length) return [];
  const n = am.length, m = bm.length;
  if (!n || !m || n * m > 4e6) return [{ start: p, del: n, ins: bm }];
  // Plus longue sous-séquence commune.
  const w = m + 1;
  const t = new Uint16Array((n + 1) * w);
  for (let i = n - 1; i >= 0; i--) {
    for (let j = m - 1; j >= 0; j--) {
      t[i * w + j] = am[i] === bm[j] ? t[(i + 1) * w + j + 1] + 1
        : Math.max(t[(i + 1) * w + j], t[i * w + j + 1]);
    }
  }
  const ops = [];
  let i = 0, j = 0, cur = null;
  const flush = () => { if (cur) { ops.push(cur); cur = null; } };
  while (i < n || j < m) {
    if (i < n && j < m && am[i] === bm[j]) { flush(); i++; j++; continue; }
    if (!cur) cur = { start: p + i, del: 0, ins: '' };
    if (j < m && (i === n || t[i * w + j + 1] >= t[(i + 1) * w + j])) cur.ins += bm[j++];
    else { cur.del++; i++; }
  }
  flush();
  return ops;
}

export class Paragraph {
  constructor(el, part, info) {
    this.el = el;
    this.part = part;
    Object.assign(this, info);
    this.modified = false;
    this.refresh();
    this.original = this.text;
  }

  refresh() {
    this.items = scan(this.el);
    this.atoms = this.items.filter((it) => !it.opaque);
    this.text = this.atoms.map((a) => a.ch).join('');
  }

  /** Remplace le texte du paragraphe. Renvoie true si quelque chose a changé. */
  setText(newText) {
    newText = newText.replace(/\r\n?/g, '\n');
    const ops = diff(this.text, newText);
    if (!ops.length) return false;
    for (let k = ops.length - 1; k >= 0; k--) this._apply(ops[k]);
    this.refresh();
    this._normalizeSpaces();
    this.refresh();
    this.modified = this.text !== this.original;
    this.part.dirty = true;
    return true;
  }

  _make(name) {
    const doc = this.el.ownerDocument;
    return doc.createElementNS(NS.text, (this.el.prefix || 'text') + ':' + name);
  }

  _apply({ start, del, ins }) {
    const atoms = this.atoms;
    for (let i = start + del - 1; i >= start; i--) {
      const a = atoms[i];
      if (a.node) a.node.deleteData(a.offset, 1);
      else if (isText(a.el, 's')) {
        const c = parseInt(a.el.getAttributeNS(NS.text, 'c') || '1', 10) || 1;
        if (c > 1) a.el.setAttributeNS(NS.text, (a.el.prefix || 'text') + ':c', String(c - 1));
        else a.el.remove();
      } else a.el.remove();
    }
    if (!ins) return;

    // Point d'insertion : juste après le caractère précédent (on hérite ainsi de sa mise en forme).
    let parent, before;
    const prev = atoms[start - 1], next = atoms[start + del];
    if (prev) {
      if (prev.node) { before = prev.node.splitText(prev.offset + 1); parent = prev.node.parentNode; }
      else { parent = prev.el.parentNode; before = prev.el.nextSibling; }
    } else if (next) {
      if (next.node) {
        let off = next.offset;
        for (let i = start; i < start + del; i++) if (atoms[i].node === next.node) off--;
        before = off > 0 ? next.node.splitText(off) : next.node;
        parent = next.node.parentNode;
      } else { parent = next.el.parentNode; before = next.el; }
    } else {
      const first = atoms[0];
      if (first && first.node && first.node.parentNode) { parent = first.node.parentNode; before = first.node.nextSibling; }
      else { parent = this.el; before = null; }
    }
    const doc = this.el.ownerDocument;
    for (const piece of ins.split(/(\n|\t)/)) {
      if (!piece) continue;
      const node = piece === '\n' ? this._make('line-break')
        : piece === '\t' ? this._make('tab')
        : doc.createTextNode(piece);
      parent.insertBefore(node, before);
    }
  }

  /** En ODF, plusieurs espaces consécutives (ou une espace en début de paragraphe)
   *  doivent être codées par <text:s/>, sinon elles disparaissent à l'ouverture. */
  _normalizeSpaces() {
    const atoms = this.atoms;
    for (let i = atoms.length - 1; i >= 0; i--) {
      const a = atoms[i];
      if (!a.node || a.node.data[a.offset] !== ' ') continue;
      const prev = atoms[i - 1];
      const prevIsPlainChar = prev && prev.node && !/\s/.test(prev.node.data[prev.offset]);
      if (prevIsPlainChar && i !== atoms.length - 1) continue;
      const rest = a.offset > 0 ? a.node.splitText(a.offset) : a.node;
      rest.deleteData(0, 1);
      rest.parentNode.insertBefore(this._make('s'), rest);
    }
  }
}

export class OdfDocument {
  /** @param {ArrayBuffer|Uint8Array|Blob} data */
  static async open(data) {
    let zip;
    try { zip = await JSZip.loadAsync(data); }
    catch { throw new Error("Ce fichier n'est pas un document OpenDocument valide."); }
    const mimeFile = zip.file('mimetype');
    if (!mimeFile || !zip.file('content.xml')) throw new Error("Ce fichier n'est pas un document OpenDocument (.odt, .odg, .odp).");
    const mimetype = (await mimeFile.async('string')).trim();
    const manifest = zip.file('META-INF/manifest.xml');
    if (manifest && (await manifest.async('string')).includes('encryption-data')) {
      throw new Error('Ce document est protégé par mot de passe : impossible de le modifier ici.');
    }
    const doc = new OdfDocument();
    doc.zip = zip;
    doc.mimetype = mimetype;
    doc.parts = [];
    doc.paragraphs = [];
    for (const name of ['content.xml', 'styles.xml']) {
      const f = zip.file(name);
      if (!f) continue;
      const xml = new DOMParser().parseFromString(await f.async('string'), 'application/xml');
      if (xml.getElementsByTagName('parsererror').length) throw new Error(name + ' est illisible (XML invalide).');
      const part = { name, xml, dirty: false };
      doc.parts.push(part);
      let root = xml.documentElement;
      if (name === 'styles.xml') {
        root = xml.getElementsByTagNameNS(NS.office, 'master-styles')[0];
        if (!root) continue;
      }
      const walker = xml.createTreeWalker(root, NodeFilter.SHOW_ELEMENT);
      for (let el = walker.currentNode; el; el = walker.nextNode()) {
        if (!isText(el, 'p') && !isText(el, 'h')) continue;
        const info = describe(el, name);
        if (!info) continue;
        const para = new Paragraph(el, part, info);
        if (para.atoms.length) doc.paragraphs.push(para);
      }
    }
    return doc;
  }

  get modifiedCount() { return this.paragraphs.filter((p) => p.modified).length + (this.structural || 0); }

  /** Document texte vierge, à partir du modèle fourni avec l'outil : un titre et un paragraphe
   *  vides, et les styles « titre de partie » / « sous-partie » prêts à servir. */
  static async blank(data) {
    const doc = await OdfDocument.open(data);
    const [title, h1, h2, body] = doc.paragraphs;
    doc.prototypes = { title: title.el, h1: h1.el, h2: h2.el, text: body.el };
    for (const p of [h1, h2]) { p.el.remove(); doc.paragraphs.splice(doc.paragraphs.indexOf(p), 1); }
    for (const p of [title, body]) { p.setText(''); p.original = ''; p.modified = false; }
    title.placeholder = 'Titre du document';
    doc.isNew = true;
    return doc;
  }

  /** Ajoute un paragraphe vide après celui-ci. kind : title | h1 | h2 | text pour un nouveau
   *  document ; sinon le nouveau paragraphe reprend le style de son voisin. */
  addAfter(para, kind = '') {
    const model = (kind && this.prototypes?.[kind]) || para.el;
    const el = model.cloneNode(false);
    el.removeAttribute('xml:id');
    const item = para.el.parentNode;
    if (isText(item, 'list-item') && item.lastElementChild === para.el && model === para.el) {
      // Dans une liste : un nouvel élément de liste (une nouvelle puce).
      const next = item.cloneNode(false);
      next.removeAttribute('xml:id');
      next.append(el);
      item.after(next);
    } else para.el.after(el);
    const added = new Paragraph(el, para.part, describe(el, para.part.name) || { kind: 'p', level: 0, tags: [], group: para.group });
    added.added = true;
    this.paragraphs.splice(this.paragraphs.indexOf(para) + 1, 0, added);
    para.part.dirty = true;
    this.structural = (this.structural || 0) + 1;
    return added;
  }

  /** Un paragraphe peut être supprimé s'il ne contient que du texte et n'est pas seul dans son cadre. */
  canRemove(para) {
    if (para.items.some((it) => it.opaque) || this.paragraphs.length < 2) return false;
    const parent = para.el.parentNode;
    if (isText(parent, 'list-item')) return true;
    // Une cellule de tableau, une forme ou un en-tête doit garder au moins un paragraphe.
    return [...parent.children].filter((c) => isText(c, 'p') || isText(c, 'h')).length > 1 || parent.localName === 'text';
  }

  remove(para) {
    if (!this.canRemove(para)) throw new Error('Ce paragraphe ne peut pas être supprimé ici.');
    const parent = para.el.parentNode;
    para.el.remove();
    if (isText(parent, 'list-item') && !parent.children.length) parent.remove();
    this.paragraphs.splice(this.paragraphs.indexOf(para), 1);
    para.part.dirty = true;
    this.structural = (this.structural || 0) + 1;
  }

  /** Reconstruit le fichier. Seules les parties XML modifiées sont réécrites. */
  async save() {
    const out = new JSZip();
    // Le fichier « mimetype » doit être le premier et non compressé.
    out.file('mimetype', this.mimetype, { compression: 'STORE' });
    for (const [name, entry] of Object.entries(this.zip.files)) {
      if (name === 'mimetype') continue;
      if (entry.dir) { out.folder(name); continue; }
      const part = this.parts.find((p) => p.name === name && p.dirty);
      const opts = { date: entry.date, compression: 'DEFLATE' };
      if (part) out.file(name, XML_DECL + new XMLSerializer().serializeToString(part.xml).replace(/^<\?xml[^>]*\?>\s*/, ''), opts);
      else out.file(name, await entry.async('uint8array'), opts);
    }
    return out.generateAsync({ type: 'blob', mimeType: this.mimetype, compressionOptions: { level: 6 } });
  }
}
