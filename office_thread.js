// Code exécuté dans le fil d'exécution de LibreOffice (WebAssembly).
// Il pilote LibreOffice via son API UNO, à la demande de la page (office.js).

import { ZetaHelperThread } from './vendor/zetajs/zetaHelper.js';

const zHT = new ZetaHelperThread();
const { zetajs, css, desktop, thrPort, context } = zHT;

const HYPH_PATH = '/instdir/share/dict/ooo/hyph_fr_FR.dic';
let xModel = null;
let docUrl = null;

/** Déclare le dictionnaire de césure français (sans lui, les fins de ligne
 *  des textes justifiés ne tombent pas comme dans LibreOffice de bureau). */
function setupHyphenation() {
  const provider = context.getServiceManager().createInstanceWithContext('com.sun.star.configuration.ConfigurationProvider', context);
  const dicts = provider.createInstanceWithArguments('com.sun.star.configuration.ConfigurationUpdateAccess', [
    new css.beans.NamedValue({ Name: 'nodepath', Value: '/org.openoffice.Office.Linguistic/ServiceManager/Dictionaries' }),
  ]);
  if (dicts.hasByName('HyphDic_fr')) return;
  const strings = (a) => new zetajs.Any(zetajs.type.sequence(zetajs.type.string), a);
  const node = dicts.createInstance();
  node.setPropertyValue('Locations', strings(['file://' + HYPH_PATH]));
  node.setPropertyValue('Format', 'DICT_HYPH');
  node.setPropertyValue('Locales', strings(['fr-FR', 'fr-BE', 'fr-CA', 'fr-CH', 'fr-LU', 'fr-MC']));
  dicts.insertByName('HyphDic_fr', node);
  dicts.commitChanges();
}

function kind() {
  for (const [name, service] of [
    ['writer', 'com.sun.star.text.TextDocument'],
    ['impress', 'com.sun.star.presentation.PresentationDocument'],
    ['draw', 'com.sun.star.drawing.DrawingDocument'],
    ['calc', 'com.sun.star.sheet.SpreadsheetDocument'],
  ]) if (xModel.supportsService(service)) return name;
  return 'writer';
}

const handlers = {
  load({ path }) {
    docUrl = 'file://' + path;
    xModel = desktop.loadComponentFromURL(docUrl, '_default', 0, []);
    if (!xModel) throw new Error("LibreOffice n'a pas pu ouvrir ce document.");
    // La fenêtre du document occupe toute la zone d'affichage.
    css.awt.Toolkit.create(context).getActiveTopWindow().FullScreen = true;
    xModel.addModifyListener(zetajs.unoObject([css.util.XModifyListener], {
      disposing() {},
      modified() { thrPort.postMessage({ event: 'modified', value: xModel.isModified() }); },
    }));
    return { kind: kind() };
  },
  save() {
    xModel.store();
    return {};
  },
  pdf({ path }) {
    xModel.storeToURL('file://' + path, [
      new css.beans.PropertyValue({ Name: 'FilterName', Value: kind() + '_pdf_Export' }),
    ]);
    return {};
  },
  fonts() {
    const device = css.awt.Toolkit.create(context).createScreenCompatibleDevice(1, 1);
    return { names: [...new Set([...device.getFontDescriptors()].map((f) => f.Name))] };
  },
};

thrPort.onmessage = (e) => {
  const { id, cmd } = e.data;
  try {
    thrPort.postMessage({ id, ok: true, result: handlers[cmd](e.data) });
  } catch (err) {
    let message = String(err?.message || err);
    try { message = zetajs.catchUnoException(err).Message || message; } catch { /* pas une exception UNO */ }
    thrPort.postMessage({ id, ok: false, error: message });
  }
};

let hyphenation = true;
try { setupHyphenation(); } catch (e) { hyphenation = false; console.warn('Césure française indisponible :', e); }
thrPort.postMessage({ event: 'ready', hyphenation });
