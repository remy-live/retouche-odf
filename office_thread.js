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

const FILTERS = { odt: 'writer8', ott: 'writer8_template', odg: 'draw8', otg: 'draw8_template', odp: 'impress8', otp: 'impress8_template', ods: 'calc8' };

let drawModel = null;    // document Draw temporaire, pendant l'édition d'un dessin
let edit = null;         // dessin d'origine et son placement dans le document

// Propriétés qui fixent la place d'un dessin dans un document texte.
const PLACEMENT = [
  'AnchorType', 'AnchorPageNo', 'HoriOrient', 'HoriOrientRelation', 'HoriOrientPosition',
  'VertOrient', 'VertOrientRelation', 'VertOrientPosition',
  'Surround', 'SurroundContour', 'Opaque', 'LeftMargin', 'RightMargin', 'TopMargin', 'BottomMargin',
];

/** Les formes sélectionnées dans un document, ou null si la sélection est du texte. */
function selectedShapes(model) {
  try {
    const selection = zetajs.fromAny(model.getCurrentController().getSelection());
    const shapes = selection?.queryInterface(zetajs.type.interface(css.drawing.XShapes));
    return shapes && shapes.getCount() > 0 ? shapes : null;
  } catch { return null; }
}

const sameObject = (a, b) => { try { return zetajs.sameUnoObject(a, b); } catch { return false; } };

function closeDraw() {
  try { drawModel.setModified(false); drawModel.close(true); } catch (e) { console.warn(e); }
  drawModel = null;
  edit = null;
}

/** Envoie une commande « .uno: » ; renvoie false si LibreOffice ne la propose pas ici. */
function run(controller, command, params = []) {
  const url = zHT.transformUrl(command);
  const dispatcher = zHT.queryDispatch(controller, url);
  if (!dispatcher) return false;
  dispatcher.dispatch(url, params);
  return true;
}

const handlers = {
  load({ path }) {
    docUrl = 'file://' + path;
    xModel = desktop.loadComponentFromURL(docUrl, '_default', 0, []);
    if (!xModel) throw new Error("LibreOffice n'a pas pu ouvrir ce document.");
    // La fenêtre du document occupe toute la zone d'affichage.
    const topWindow = css.awt.Toolkit.create(context).getActiveTopWindow()
      || xModel.getCurrentController().getFrame().getContainerWindow();
    topWindow.FullScreen = true;
    xModel.addModifyListener(zetajs.unoObject([css.util.XModifyListener], {
      disposing() {},
      modified() { thrPort.postMessage({ event: 'modified', value: xModel.isModified() }); },
    }));
    xModel.getCurrentController().addSelectionChangeListener(zetajs.unoObject([css.view.XSelectionChangeListener], {
      disposing() {},
      selectionChanged() { if (!drawModel) thrPort.postMessage({ event: 'selection', shape: !!selectedShapes(xModel) }); },
    }));
    return { kind: kind() };
  },

  /** Ouvre le dessin sélectionné dans Draw, sur une page à sa taille. */
  drawStart() {
    const controller = xModel.getCurrentController();
    let shapes = selectedShapes(xModel);
    if (!shapes) throw new Error("Sélectionnez d'abord un dessin dans le document.");
    if (shapes.getCount() > 1) { run(controller, 'FormatGroup'); shapes = selectedShapes(xModel); }
    const shape = shapes.getByIndex(0);
    const props = {};
    for (const name of PLACEMENT) { try { props[name] = shape.getPropertyValue(name); } catch { /* propriété absente */ } }
    let anchor = null;
    try { anchor = shape.getAnchor(); } catch { /* ancré à la page */ }
    run(controller, 'Copy');

    drawModel = desktop.loadComponentFromURL('private:factory/sdraw', '_blank', 0, []);
    const drawController = drawModel.getCurrentController();
    drawController.getFrame().getContainerWindow().FullScreen = true;
    run(drawController, 'Paste');
    const page = drawModel.getDrawPages().getByIndex(0);
    if (page.getCount() === 0) {
      closeDraw();
      throw new Error("Ce dessin n'a pas pu être transmis à Draw.");
    }
    // Page aux dimensions du dessin, avec une marge de travail de 2 cm.
    const pasted = page.getByIndex(0);
    const size = pasted.getSize(), margin = 2000;
    for (const side of ['BorderLeft', 'BorderRight', 'BorderTop', 'BorderBottom']) page.setPropertyValue(side, 0);
    page.setPropertyValue('Width', size.Width + 2 * margin);
    page.setPropertyValue('Height', size.Height + 2 * margin);
    pasted.setPosition(new css.awt.Point({ X: margin, Y: margin }));
    run(drawController, 'ZoomPage');
    edit = { shape, props, anchor };
    return { count: page.getCount() };
  },

  /** Referme Draw ; avec keep, le dessin modifié remplace l'original dans le document. */
  drawFinish({ keep }) {
    if (!drawModel) return {};
    const controller = xModel.getCurrentController();
    let replaced = false;
    if (keep) {
      const drawController = drawModel.getCurrentController();
      run(drawController, 'SelectAll');
      let shapes = selectedShapes(drawModel);
      if (shapes && shapes.getCount() > 1) { run(drawController, 'FormatGroup'); shapes = selectedShapes(drawModel); }
      if (shapes) {
        run(drawController, 'Copy');
        // On colle d'abord le nouveau dessin ; l'original n'est retiré qu'une fois le collage réussi.
        if (edit.anchor) { try { controller.select(edit.anchor.getStart()); } catch { /* ancre indisponible */ } }
        run(controller, 'Paste');
        const pasted = selectedShapes(xModel);
        const shape = pasted && pasted.getByIndex(0);
        if (shape && !sameObject(shape, edit.shape)) {
          for (const name of PLACEMENT) {
            if (!(name in edit.props)) continue;
            try { shape.setPropertyValue(name, edit.props[name]); } catch { /* non modifiable */ }
          }
          xModel.getDrawPage().remove(edit.shape);
          replaced = true;
        }
      }
    }
    closeDraw();
    return { replaced };
  },
  /** Interface épurée (document seul) ou interface LibreOffice complète. */
  ui({ full }) {
    const controller = xModel.getCurrentController();
    const layout = controller.getFrame().getPropertyValue('LayoutManager');
    layout.setVisible(full); // menus, barres d'outils, barre latérale, barre d'état
    const flag = (name, value) => [new css.beans.PropertyValue({ Name: name, Value: value })];
    const done = {};
    done.ruler = kind() === 'writer' ? run(controller, 'Ruler', flag('Ruler', full))
      : run(controller, 'ShowRuler', flag('ShowRuler', full));
    if (!full && kind() === 'writer') done.zoom = run(controller, 'ZoomPageWidth');
    return done;
  },
  /** Exécute une commande LibreOffice (« Undo », « ZoomPlus »…). */
  dispatch({ command }) {
    return { done: run((drawModel || xModel).getCurrentController(), command) };
  },
  /** Écrit l'état actuel du document dans un fichier, au format d'origine. */
  save({ path }) {
    const filter = FILTERS[path.split('.').pop()];
    if (!filter) throw new Error('Format de fichier non pris en charge pour l’enregistrement.');
    xModel.storeToURL('file://' + path, [new css.beans.PropertyValue({ Name: 'FilterName', Value: filter })]);
    xModel.setModified(false);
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
