// Renommer le document ouvert, depuis son nom dans la barre de l'éditeur.
import * as drive from './drive.js';

/** Demande un nouveau nom et l'applique là où se trouve le fichier.
 *  `doc` porte { name, source, driveId, handle, rev }. Rend un message à afficher, ou null si rien n'a changé. */
export async function renameDocument(doc) {
  const ext = /\.\w+$/.exec(doc.name)?.[0] || '';
  let name = prompt('Nom du document :', doc.name.slice(0, doc.name.length - ext.length));
  if (!name || !name.trim()) return null;
  name = name.trim().replace(/[\\/:*?"<>|]/g, '-');
  if (ext && !name.toLowerCase().endsWith(ext.toLowerCase())) name += ext;
  if (name === doc.name) return null;

  if (doc.source === 'drive') {
    if (!drive.isConnected()) await drive.connectInNewTab();
    const info = await drive.rename(doc.driveId, name);
    doc.name = info.name;
    doc.rev = info.headRevisionId || info.modifiedTime;
    return 'Renommé dans Google Drive.';
  }
  if (doc.handle) {
    if (typeof doc.handle.move !== 'function') throw new Error("Ce navigateur ne sait pas renommer un fichier de l'ordinateur : utilisez « Enregistrer une copie… ».");
    if (await doc.handle.requestPermission({ mode: 'readwrite' }) !== 'granted') throw new Error('Modification du fichier refusée par le navigateur.');
    try { await doc.handle.move(name); }
    catch (e) { throw new Error("Le fichier n'a pas pu être renommé sur l'ordinateur (" + (e.message || e.name) + ') : utilisez « Enregistrer une copie… ».'); }
    doc.name = doc.handle.name;
    return "Fichier renommé sur l'ordinateur.";
  }
  doc.name = name;
  return doc.source === 'new' ? 'Nom retenu : il sera proposé au premier enregistrement.' : 'Nom retenu pour le prochain téléchargement.';
}
