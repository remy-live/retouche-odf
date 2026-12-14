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

const watchers = [];     // écouteurs d'état, gardés en vie
const latest = {};       // dernier état connu de chaque commande suivie (active ?)
let fullUi = false;      // interface complète de LibreOffice affichée
let drawModel = null;    // document Draw temporaire, pendant l'édition d'un dessin
let lastFound = null;    // dernière cellule trouvée par la recherche (tableur)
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

// Les dessins voyagent entre Writer et Draw sous forme de fichier ODF « à plat », sans passer
// par le presse-papiers : dans un navigateur, celui-ci est asynchrone et soumis à autorisation.
const FLAT_DRAW = 'OpenDocument Drawing Flat XML';
const isDrawingFlavor = (flavor) => flavor.MimeType.startsWith('application/x-openoffice-drawing');
const plain = (value) => (value && value.val !== undefined ? value.val : value);
const filterArgs = (name) => [new css.beans.PropertyValue({ Name: 'FilterName', Value: name })];

/** Ouvre dans Draw le dessin sélectionné dans Writer. Rend le modèle Draw et le format d'échange. */
function openInDraw(controller) {
  const transferable = controller.getTransferable();
  const flavors = Array.from(transferable.getTransferDataFlavors());
  const flavor = flavors.find(isDrawingFlavor);
  if (!flavor) throw new Error('format de dessin absent : ' + flavors.map((f) => f.MimeType.slice(0, 40)).join(' ; '));
  const bytes = plain(transferable.getTransferData(flavor));
  const file = css.io.TempFile.create(context);
  const output = file.getOutputStream();
  output.writeBytes(bytes);
  output.closeOutput();
  const model = desktop.loadComponentFromURL(file.Uri, '_blank', 0, filterArgs(FLAT_DRAW));
  if (!model) throw new Error('Draw n\'a pas pu lire le dessin');
  return { model, flavor };
}

const toText = (bytes) => new TextDecoder().decode(Uint8Array.from(bytes, (b) => b & 255));
const toBytes = (text) => Array.from(new TextEncoder().encode(text), (b) => (b > 127 ? b - 256 : b));

/** Réduit un fichier Draw « à plat » au format d'échange de dessin attendu par Writer :
 *  styles et formes seulement, sans métadonnées, réglages ni pages maîtresses. */
function drawingOnly(xml) {
  for (const part of ['meta', 'settings', 'scripts', 'master-styles']) {
    xml = xml.replace(new RegExp(`<office:${part}[\\s>][\\s\\S]*?</office:${part}>|<office:${part}/>`), '');
  }
  return xml.replace(/<draw:page\s[^>]*>/, '<draw:page>');
}

/** Insère dans Writer le contenu du document Draw. */
function insertFromDraw(model, flavor, controller) {
  const file = css.io.TempFile.create(context);
  model.storeToURL(file.Uri, filterArgs(FLAT_DRAW));
  const access = css.ucb.SimpleFileAccess.create(context);
  const input = access.openFileRead(file.Uri);
  const out = {};
  input.readBytes(out, access.getSize(file.Uri));
  input.closeInput();
  const data = new zetajs.Any(zetajs.type.sequence(zetajs.type.byte), toBytes(drawingOnly(toText(out.val))));
  controller.insertTransferable(zetajs.unoObject([css.datatransfer.XTransferable], {
    getTransferData() { return data; },
    getTransferDataFlavors() { return [flavor]; },
    isDataFlavorSupported(asked) { return isDrawingFlavor(asked); },
  }));
}

const sameObject = (a, b) => { try { return zetajs.sameUnoObject(a, b); } catch { return false; } };

function closeDraw() {
  try { drawModel.setModified(false); drawModel.close(true); } catch (e) { console.warn(e); }
  drawModel = null;
  edit = null;
}

/** État actuel d'une commande à bascule, demandé à LibreOffice à l'instant (true, false, ou null si inconnu). */
function isActive(controller, command) {
  const url = zHT.transformUrl(command);
  const dispatcher = zHT.queryDispatch(controller, url);
  if (!dispatcher) return null;
  let on = null;
  const listener = zetajs.unoObject([css.frame.XStatusListener], {
    disposing() {},
    statusChanged(state) { on = zetajs.fromAny(state.State) === true; },
  });
  dispatcher.addStatusListener(listener, url);   // LibreOffice répond aussitôt avec l'état courant
  try { dispatcher.removeStatusListener(listener, url); } catch (e) { console.warn(e); }
  return on;
}

/** « SelectObject » est une bascule : on ne l'envoie que si l'état voulu n'est pas déjà là. */
function setSelectMode(controller, on) {
  const now = isActive(controller, 'SelectObject');
  if (now === on) return false;
  return run(controller, 'SelectObject');
}

/** Style de forme par les commandes de LibreOffice (elles entrent dans son historique d'annulation).
 *  Sur une sélection, elles la modifient ; sans sélection, elles règlent le style du prochain tracé. */
function nativeStyle(controller, props) {
  const arg = (Name, Value) => [new css.beans.PropertyValue({ Name, Value })];
  const long = (n) => new zetajs.Any(zetajs.type.long, n);
  const done = {};
  const send = (command, name, value) => { try { done[command] = run(controller, command, arg(name, value)); } catch (e) { done[command] = String(e); } };
  if (props.FillStyle) send('FillStyle', 'FillStyle', css.drawing.FillStyle[props.FillStyle]);
  if (props.FillColor !== undefined && props.FillStyle !== 'NONE') send('FillColor', 'FillColor', long(props.FillColor));
  if (props.LineStyle) send('XLineStyle', 'XLineStyle', css.drawing.LineStyle[props.LineStyle]);
  if (props.LineStyle === 'DASH' && props.LineDash) {
    const short = (n) => new zetajs.Any(zetajs.type.short, n);
    const d = DASHES[props.LineDash];
    const url = zHT.transformUrl('LineDash');
    const dispatcher = zHT.queryDispatch(controller, url);
    done.LineDash = !!dispatcher;
    dispatcher?.dispatch(url, [['Style', short(d.round ? 1 : 0)], ['Dots', short(d.dots)], ['DotLen', long(d.dotLen)], ['Dashes', short(d.dashes)], ['DashLen', long(d.dashLen)], ['Distance', long(d.distance)]]
      .map(([Name, Value]) => new css.beans.PropertyValue({ Name: 'LineDash.' + Name, Value })));
  }
  if (props.LineColor !== undefined && props.LineStyle !== 'NONE') send('XLineColor', 'XLineColor', long(props.LineColor));
  // Dans un document texte, cette commande compte en twips (1/1440 de pouce) et non en centièmes de millimètre.
  const writer = controller.getModel().supportsService('com.sun.star.text.TextDocument');
  if (props.LineWidth !== undefined) send('LineWidth', 'LineWidth', long(writer ? Math.round(props.LineWidth * 1440 / 2540) : props.LineWidth));
  return done;
}
const DASHES = {
  dash: { round: false, dots: 0, dotLen: 0, dashes: 1, dashLen: 200, distance: 150 },
  dot: { round: true, dots: 1, dotLen: 0, dashes: 0, dashLen: 0, distance: 120 },
};
const NATIVE_STYLE = new Set(['FillStyle', 'FillColor', 'LineStyle', 'LineDash', 'LineColor', 'LineWidth']);

/** Envoie une commande « .uno: » ; renvoie false si LibreOffice ne la propose pas ici. */
function run(controller, command, params = []) {
  const url = zHT.transformUrl(command);
  const dispatcher = zHT.queryDispatch(controller, url);
  if (!dispatcher) return false;
  dispatcher.dispatch(url, params);
  return true;
}

const handlers = {
  load({ path, factory }) {
    docUrl = factory ? 'private:factory/' + factory : 'file://' + path;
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

  /** Pour les tests : sélectionne le dessin de rang donné dans le document. */
  selectShape({ index }) {
    const page = xModel.getDrawPage();
    if (index >= page.getCount()) return { count: page.getCount() };
    const shape = page.getByIndex(index);
    xModel.getCurrentController().select(shape);
    let name = '';
    try { name = shape.getPropertyValue('Name'); } catch { /* sans nom */ }
    return { count: page.getCount(), type: shape.getShapeType(), name, selected: !!selectedShapes(xModel) };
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
    let flavor = null, via = 'fichier';
    try {
      controller.select(shape); // la vue doit bien porter le dessin, pas un curseur de texte
      ({ model: drawModel, flavor } = openInDraw(controller));
    } catch (e) {
      // Repli : copier-coller par le presse-papiers.
      console.warn('Ouverture directe du dessin impossible :', e);
      via = 'presse-papiers';
      drawModel = desktop.loadComponentFromURL('private:factory/sdraw', '_blank', 0, []);
      run(controller, 'Copy');
      run(drawModel.getCurrentController(), 'Paste');
    }
    const drawController = drawModel.getCurrentController();
    drawController.getFrame().getContainerWindow().FullScreen = true;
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
    let name = '', zOrder = null;
    try { name = shape.getPropertyValue('Name'); } catch { /* sans nom */ }
    try { zOrder = shape.getPropertyValue('ZOrder'); } catch { /* sans ordre */ }
    const drawSize = pasted.getSize();
    edit = { flavor, shape, props, anchor, name, zOrder, size: shape.getSize(), drawSize: [drawSize.Width, drawSize.Height] };
    return { count: page.getCount(), via };
  },

  /** Referme Draw ; avec keep, le dessin modifié remplace l'original dans le document. */
  drawFinish({ keep }) {
    if (!drawModel) return {};
    const controller = xModel.getCurrentController();
    let replaced = false, sizes = null, reason = '';
    if (keep) {
      const drawController = drawModel.getCurrentController();
      // Si l'on est encore « entré » dans un groupe, on en sort : c'est tout le dessin qui revient.
      for (let depth = 0; depth < 6; depth++) run(drawController, 'LeaveGroup');
      run(drawController, 'SelectAll');
      let shapes = selectedShapes(drawModel);
      if (shapes && shapes.getCount() > 1) { run(drawController, 'FormatGroup'); shapes = selectedShapes(drawModel); }
      // Dessin non redimensionné dans Draw : on lui rendra sa taille exacte d'origine
      // (le copier-coller l'arrondit au centième de millimètre, ce qui peut décaler le texte).
      let sameSize = false;
      if (!shapes) reason = 'vide:' + drawModel.getDrawPages().getByIndex(0).getCount();
      if (shapes) { const z = shapes.getByIndex(0).getSize(); sameSize = z.Width === edit.drawSize[0] && z.Height === edit.drawSize[1]; }
      if (shapes) {
        // On insère d'abord le nouveau dessin ; l'original n'est retiré qu'une fois l'insertion réussie.
        // Le curseur doit être dans le texte (à l'ancre du dessin) : avec un dessin sélectionné, rien ne s'insère.
        let placed = false;
        if (edit.anchor) { try { placed = controller.select(edit.anchor.getStart()); } catch { /* ancre indisponible */ } }
        if (!placed || selectedShapes(xModel)) { try { controller.select(xModel.getText().getStart()); } catch { /* pas de texte */ } }
        const page = xModel.getDrawPage();
        const known = [];
        for (let i = 0; i < page.getCount(); i++) known.push(page.getByIndex(i));
        let via = 'fichier';
        try {
          if (!edit.flavor) throw new Error('format inconnu');
          insertFromDraw(drawModel, edit.flavor, controller);
        } catch (e) {
          console.warn('drawFinish: retour direct impossible : ' + (e && e.message || e));
          via = 'presse-papiers';
          run(drawController, 'Copy');
          run(controller, 'Paste');
        }
        // Le nouveau dessin est celui que la page ne contenait pas avant l'insertion.
        let shape = null;
        for (let i = page.getCount() - 1; i >= 0 && !shape; i--) {
          const candidate = page.getByIndex(i);
          if (!known.some((k) => sameObject(k, candidate))) shape = candidate;
        }
        reason = via + ':' + known.length + '>' + page.getCount() + (selectedShapes(xModel) ? ' dessin sélectionné' : '') + (placed ? '' : ' sans ancre');
        if (shape) {
          for (const name of PLACEMENT) {
            if (!(name in edit.props)) continue;
            try { shape.setPropertyValue(name, edit.props[name]); } catch { /* non modifiable */ }
          }
          if (sameSize) { try { shape.setSize(edit.size); } catch { /* taille non modifiable */ } }
          if (edit.name) { try { shape.setPropertyValue('Name', edit.name); } catch { /* nom refusé */ } }
          const now = shape.getSize();
          sizes = { before: [edit.size.Width, edit.size.Height], after: [now.Width, now.Height] };
          xModel.getDrawPage().remove(edit.shape);
          if (edit.zOrder !== null) { try { shape.setPropertyValue('ZOrder', edit.zOrder); } catch { /* ordre non modifiable */ } }
          replaced = true;
        }
      }
    }
    closeDraw();
    return { replaced, sizes, reason };
  },
  /** Masque de nouveau les barres de LibreOffice (elles reviennent après l'insertion d'un objet). */
  tidy() {
    if (fullUi) return {};
    const layout = (drawModel || xModel).getCurrentController().getFrame().getPropertyValue('LayoutManager');
    const shown = [];
    for (const bar of ['private:resource/statusbar/statusbar', 'private:resource/menubar/menubar']) {
      try { if (layout.isElementVisible(bar)) { shown.push(bar); layout.hideElement(bar); } } catch (e) { console.warn(e); }
    }
    layout.setVisible(false);
    return { shown };
  },
  /** Interface épurée (document seul) ou interface LibreOffice complète. */
  ui({ full }) {
    const controller = xModel.getCurrentController();
    const layout = controller.getFrame().getPropertyValue('LayoutManager');
    fullUi = full;
    layout.setVisible(full); // menus, barres d'outils, barre latérale, barre d'état
    const flag = (name, value) => [new css.beans.PropertyValue({ Name: name, Value: value })];
    const done = {};
    done.ruler = kind() === 'writer' ? run(controller, 'Ruler', flag('Ruler', full))
      : run(controller, 'ShowRuler', flag('ShowRuler', full));
    if (!full && kind() === 'writer') done.zoom = run(controller, 'ZoomPageWidth');
    return done;
  },
  /** Exécute une commande LibreOffice (« Undo », « ZoomPlus »…). */
  dispatch({ command, args }) {
    const params = Object.entries(args || {}).map(([Name, value]) => new css.beans.PropertyValue({
      Name, Value: Name === 'FontHeight.Height' ? new zetajs.Any(zetajs.type.float, value)
        : value && value.type ? new zetajs.Any(zetajs.type[value.type], value.value)
        : Number.isInteger(value) ? new zetajs.Any(zetajs.type.long, value) : value,
    }));
    return { done: run((drawModel || xModel).getCurrentController(), command, params) };
  },
  /** Surligne le texte sélectionné (color < 0 : retire le surlignage). La commande « .uno: » équivalente
   *  n'agit qu'une fois sur deux ; on écrit donc directement la propriété du texte. */
  highlight({ color }) {
    const selection = (drawModel || xModel).getCurrentController().getSelection();
    let done = 0;
    try {
      const ranges = zetajs.fromAny(selection.queryInterface(zetajs.type.interface(css.container.XIndexAccess)));
      for (let i = 0; i < ranges.getCount(); i++) {
        const range = zetajs.fromAny(ranges.getByIndex(i));
        range.setPropertyValue('CharBackColor', new zetajs.Any(zetajs.type.long, color));
        done++;
      }
    } catch (e) { console.warn('Surlignage impossible :', e); }
    return { done };
  },
  /** Échap fait quitter le mode plein cadre de LibreOffice : on le rétablit. */
  refull() {
    for (const model of [xModel, drawModel]) {
      if (!model) continue;
      try {
        const win = model.getCurrentController().getFrame().getContainerWindow();
        win.FullScreen = false;
        win.FullScreen = true;
      } catch (e) { console.warn(e); }
    }
    return {};
  },
  /** Nombre de formes de la page de dessin (pour les tests). */
  /** Insère une formule (syntaxe de LibreOffice Math) au curseur, ou modifie la formule sélectionnée. */
  formula({ text, read }) {
    const controller = xModel.getCurrentController();
    let current = null;
    try {
      const selected = zetajs.fromAny(controller.getSelection());
      const embedded = selected.queryInterface(zetajs.type.interface(css.document.XEmbeddedObjectSupplier));
      current = plain(embedded) && plain(embedded).getEmbeddedObject();
      if (current && current.getPropertyValue('Formula') === undefined) current = null;
    } catch { current = null; }
    if (read) return { text: current ? current.getPropertyValue('Formula') : null };
    if (current) { current.setPropertyValue('Formula', text); xModel.setModified(true); return { edited: true }; }
    const object = xModel.createInstance('com.sun.star.text.TextEmbeddedObject');
    object.setPropertyValue('CLSID', '078B7ABA-54FC-457F-8551-6147e776a997');
    object.setPropertyValue('AnchorType', css.text.TextContentAnchorType.AS_CHARACTER);
    const cursor = controller.getViewCursor();
    cursor.getText().insertTextContent(cursor, object, false);
    object.getEmbeddedObject().setPropertyValue('Formula', text);
    return { inserted: true };
  },
  /** Duplique les formes sélectionnées, légèrement décalées ; la copie devient la sélection. */
  duplicate() {
    const controller = xModel.getCurrentController();
    const shapes = selectedShapes(xModel);
    if (!shapes) return { done: 0 };
    const transferable = controller.getTransferable();
    const page = xModel.getDrawPage();
    const known = [];
    for (let i = 0; i < page.getCount(); i++) known.push(page.getByIndex(i));
    const first = shapes.getByIndex(0);
    let anchor = null;
    try { anchor = plain(first).getAnchor(); } catch { /* ancré à la page */ }
    let placed = false;
    if (anchor) { try { placed = controller.select(anchor.getStart()); } catch { /* ancre indisponible */ } }
    if (!placed || selectedShapes(xModel)) controller.select(controller.getViewCursor());
    let undo = null;
    try { undo = xModel.getUndoManager(); undo.enterUndoContext('Dupliquer'); } catch { undo = null; }
    let done = 0;
    try {
      controller.insertTransferable(transferable);
      for (let i = 0; i < page.getCount(); i++) {
        const shape = page.getByIndex(i);
        if (known.some((k) => sameObject(k, shape))) continue;
        const at = shape.getPosition();
        shape.setPosition(new css.awt.Point({ X: at.X + 500, Y: at.Y + 500 }));
        if (!done) controller.select(shape);
        done++;
      }
    } finally { try { undo?.leaveUndoContext(); } catch (e) { console.warn(e); } }
    return { done };
  },
  /** Répartit régulièrement les formes sélectionnées (au moins trois), horizontalement ou verticalement. */
  distribute({ axis }) {
    const model = drawModel || xModel;
    const shapes = selectedShapes(model);
    if (!shapes || shapes.getCount() < 3) return { done: 0 };
    const [at, len, key] = axis === 'x' ? ['X', 'Width', 'X'] : ['Y', 'Height', 'Y'];
    const items = [];
    for (let i = 0; i < shapes.getCount(); i++) {
      const shape = plain(shapes.getByIndex(i));
      // « BoundRect » donne la place réelle dans la page, quel que soit le paragraphe d'ancrage.
      const box = shape.getPropertyValue('BoundRect');
      items.push({ shape, start: box[at], size: box[len] });
    }
    items.sort((a, b) => a.start - b.start);
    const last = items[items.length - 1];
    const free = last.start + last.size - items[0].start - items.reduce((sum, item) => sum + item.size, 0);
    const gap = free / (items.length - 1);
    const steps = [];
    let next = items[0].start;
    for (const item of items) {
      const delta = Math.round(next - item.start);
      next += item.size + gap;
      if (!delta) continue;
      const before = item.shape.getPosition();
      const after = new css.awt.Point({ X: before.X, Y: before.Y });
      after[key] += delta;
      item.shape.setPosition(after);
      steps.push({ shape: item.shape, before, after });
    }
    if (steps.length) {
      const replay = (which) => { for (const step of steps) { try { step.shape.setPosition(step[which]); } catch (e) { console.warn(e); } } };
      try {
        model.getUndoManager().addUndoAction(zetajs.unoObject([css.document.XUndoAction], {
          getTitle() { return 'Répartir les formes'; },
          undo() { replay('before'); },
          redo() { replay('after'); },
        }));
      } catch (e) { console.warn('Historique indisponible pour la répartition :', e); }
      model.setModified(true);
    }
    return { done: items.length, moved: steps.length };
  },
  /** Recherche (et remplacement) dans un texte ou une feuille de calcul. */
  find({ text, replace, all }) {
    const controller = xModel.getCurrentController();
    const calc = kind() === 'calc';
    const where = calc ? controller.getActiveSheet() : xModel;
    if (all) {
      const descriptor = where.createReplaceDescriptor();
      descriptor.setSearchString(text);
      descriptor.setReplaceString(replace);
      return { replaced: where.replaceAll(descriptor) };
    }
    const descriptor = where.createSearchDescriptor();
    descriptor.setSearchString(text);
    const same = (value) => String(value).toLowerCase() === text.toLowerCase();
    let replaced = 0, start = null;
    if (calc) {
      if (lastFound && replace !== undefined) {
        const escaped = text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
        const formula = lastFound.getFormula();
        const changed = formula.replace(new RegExp(escaped, 'gi'), () => replace);
        if (changed !== formula) { lastFound.setFormula(changed); replaced = 1; }
      }
      start = lastFound;
    } else {
      const cursor = controller.getViewCursor();
      if (replace !== undefined && same(cursor.getString())) {
        cursor.getText().createTextCursorByRange(cursor).setString(replace);
        replaced = 1;
      }
      start = cursor.getEnd();
    }
    const next = (found) => { try { return found && plain(found); } catch { return null; } };
    let found = start ? next(where.findNext(start, descriptor)) : null, wrapped = false;
    if (!found) { found = next(where.findFirst(descriptor)); wrapped = !!start; }
    lastFound = calc ? found : null;
    if (found) controller.select(found);
    return { found: !!found, wrapped, replaced };
  },
  /** Diapositive ou page affichée : change de page (step) et indique où l'on est. */
  slide({ step = 0 }) {
    const controller = xModel.getCurrentController();
    const pages = xModel.getDrawPages();
    const count = pages.getCount();
    let index = 0;
    try { index = controller.getCurrentPage().getPropertyValue('Number') - 1; } catch (e) { console.warn(e); }
    const target = Math.max(0, Math.min(count - 1, index + step));
    if (target !== index) controller.setCurrentPage(pages.getByIndex(target));
    return { index: target, count };
  },
  /** Quelles commandes LibreOffice propose-t-il ici ? (pour les essais) */
  probe({ commands }) {
    const controller = (drawModel || xModel).getCurrentController();
    const result = {};
    for (const command of commands) {
      const url = zHT.transformUrl(command);
      const dispatcher = zHT.queryDispatch(controller, url);
      if (!dispatcher) { result[command] = null; continue; }
      let seen = 'muet';
      const listener = zetajs.unoObject([css.frame.XStatusListener], {
        disposing() {},
        statusChanged(state) { let v = 'objet'; try { v = zetajs.fromAny(state.State); } catch { /* type inconnu de zetajs */ } if (v && typeof v === 'object') v = 'objet'; seen = (state.IsEnabled ? 'oui' : 'non') + (v === undefined || v === null ? '' : ':' + v); },
      });
      dispatcher.addStatusListener(listener, url);
      try { dispatcher.removeStatusListener(listener, url); } catch { /* sans importance */ }
      result[command] = seen;
    }
    return result;
  },
  /** Formes de la page et historique d'annulation (pour les tests). */
  shapeCount() {
    let titles = [];
    try { titles = Array.from(xModel.getUndoManager().getAllUndoActionTitles()); } catch (e) { titles = [String(e)]; }
    const page = xModel.getDrawPage(), n = page.getCount(), last = {};
    if (n) {
      const shape = page.getByIndex(n - 1);
      for (const name of ['LineStyle', 'LineDashName', 'LineStartName', 'LineEndName', 'LineEndWidth', 'LineWidth', 'LineColor']) { try { last[name] = String(plain(shape.getPropertyValue(name))); } catch { /* absente */ } }
      try { const at = shape.getPosition(), size = shape.getSize(); last.box = [at.X, at.Y, size.Width, size.Height]; } catch { /* cadre de texte */ }
    }
    const all = [];
    for (let i = 0; i < n; i++) {
      const shape = page.getByIndex(i), item = {};
      try { const at = shape.getPosition(); item.at = [at.X, at.Y]; } catch { /* cadre */ }
      try { const r = shape.getPropertyValue('BoundRect'); item.bound = [r.X, r.Y, r.Width, r.Height]; } catch (e) { item.bound = String(e).slice(0, 60); }
      all.push(item);
    }
    return { n, titles, last, all };
  },
  /** Mode sélection (on : les clics choisissent des formes) ou mode écriture (off). */
  mode({ select }) {
    const controller = (drawModel || xModel).getCurrentController();
    const changed = setSelectMode(controller, select);
    return { changed, select: isActive(controller, 'SelectObject') };
  },
  /** Choisit un outil de tracé et lui donne le style courant, pour que l'aperçu pendant le tracé
   *  ait déjà les bonnes couleurs. Une forme encore sélectionnée est d'abord désélectionnée :
   *  sinon c'est elle qui recevrait ce style. */
  armTool({ command, props }) {
    const model = drawModel || xModel;
    const controller = model.getCurrentController();
    if (selectedShapes(model) && !drawModel) {
      try { controller.select(controller.getViewCursor()); } catch (e) { console.warn(e); }
    }
    // Mode sélection d'abord : choisir un outil déjà actif le désactiverait.
    const reset = setSelectMode(controller, true);
    const done = { reset, tool: run(controller, command), deselected: !selectedShapes(model) };
    if (done.deselected) Object.assign(done, nativeStyle(controller, props));
    return done;
  },
  /** Applique des propriétés de style aux formes sélectionnées (et à celles des groupes). */
  shapeStyle({ props, record = true }) {
    const model = drawModel || xModel;
    const shapes = selectedShapes(model);
    if (!shapes) return { done: 0 };
    // Un changement (« rouge plein » = style + couleur) ne doit compter que pour une annulation.
    let undo = null;
    try { undo = model.getUndoManager(); undo.enterUndoContext('Style de la forme'); } catch { undo = null; }
    try { nativeStyle(model.getCurrentController(), props); }
    finally { try { undo?.leaveUndoContext(); } catch (e) { console.warn(e); } }
    // Reste ce que les commandes ne savent pas faire simplement : les pointes de flèche.
    props = Object.fromEntries(Object.entries(props).filter(([name]) => !NATIVE_STYLE.has(name)));
    if (!Object.keys(props).length) return { done: shapes.getCount() };
    const ENUMS = { FillStyle: css.drawing.FillStyle, LineStyle: css.drawing.LineStyle };
    // LibreOffice n'inscrit pas ces changements dans son historique : on note de quoi les annuler.
    const steps = [];
    let done = 0;
    const apply = (shape) => {
      let inner = null;
      try { inner = shape.queryInterface(zetajs.type.interface(css.drawing.XShapes)); } catch { /* forme simple */ }
      inner = inner && plain(inner);
      if (inner && inner.getCount) { for (let i = 0; i < inner.getCount(); i++) apply(plain(inner.getByIndex(i))); return; }
      for (const [name, value] of Object.entries(props)) {
        try {
          const v = ENUMS[name] ? ENUMS[name][value]
            : Number.isInteger(value) ? new zetajs.Any(zetajs.type.long, value) : value;
          const before = shape.getPropertyValue(name);
          shape.setPropertyValue(name, v);
          steps.push({ shape, name, before, after: v });
          // Une flèche trop fine ne se voit pas : on lui donne une taille correcte.
          if (value && (name === 'LineEndName' || name === 'LineStartName')) shape.setPropertyValue(name.replace('Name', 'Width'), new zetajs.Any(zetajs.type.long, 300));
        } catch (e) { console.warn('Style « ' + name + ' » refusé :', e); }
      }
      done++;
    };
    for (let i = 0; i < shapes.getCount(); i++) apply(plain(shapes.getByIndex(i)));
    // record = false : retouche qui suit un tracé, elle ne doit pas compter comme une action à annuler.
    if (steps.length && record) {
      const replay = (key, list) => { for (const s of list) { try { s.shape.setPropertyValue(s.name, s[key]); } catch (e) { console.warn(e); } } };
      try {
        model.getUndoManager().addUndoAction(zetajs.unoObject([css.document.XUndoAction], {
          getTitle() { return 'Style de la forme'; },
          undo() { replay('before', [...steps].reverse()); },
          redo() { replay('after', steps); },
        }));
      } catch (e) { console.warn('Historique indisponible pour ce style :', e); }
    }
    model.setModified(true);
    return { done };
  },
  /** Suit l'état de commandes (active ? disponible ?) pour refléter la mise en forme du texte. */
  watch({ commands }) {
    const controller = xModel.getCurrentController();
    const unknown = [];
    for (const command of commands) {
      const url = zHT.transformUrl(command);
      const dispatcher = zHT.queryDispatch(controller, url);
      if (!dispatcher) { unknown.push(command); continue; }
      const listener = zetajs.unoObject([css.frame.XStatusListener], {
        disposing() {},
        statusChanged(state) {
          const value = zetajs.fromAny(state.State);
          latest[command] = value === true;
          // Police et taille : LibreOffice renvoie une structure (nom de la police, hauteur en points).
          const shown = value && typeof value === 'object' ? (command === 'StyleApply' ? value.StyleName : value.Name ?? value.Height) ?? null : null;
          thrPort.postMessage({ event: 'state', command, enabled: !!state.IsEnabled, on: value === true,
            value: typeof shown === 'number' ? Math.round(shown * 10) / 10 : shown });
        },
      });
      watchers.push(listener);
      dispatcher.addStatusListener(listener, url);
    }
    return { unknown };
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
  /** Export en lot : ouvre un document sans l'afficher, l'exporte en PDF, le referme. */
  convert({ path, out }) {
    const hidden = [new css.beans.PropertyValue({ Name: 'Hidden', Value: true }), new css.beans.PropertyValue({ Name: 'ReadOnly', Value: true })];
    const model = desktop.loadComponentFromURL('file://' + path, '_blank', 0, hidden);
    if (!model) throw new Error("LibreOffice n'a pas pu ouvrir ce document.");
    try {
      const filter = [['writer', 'com.sun.star.text.TextDocument'], ['impress', 'com.sun.star.presentation.PresentationDocument'],
        ['draw', 'com.sun.star.drawing.DrawingDocument'], ['calc', 'com.sun.star.sheet.SpreadsheetDocument']]
        .find(([, service]) => model.supportsService(service))?.[0] || 'writer';
      model.storeToURL('file://' + out, [new css.beans.PropertyValue({ Name: 'FilterName', Value: filter + '_pdf_Export' })]);
    } finally {
      try { model.close(true); } catch (e) { console.warn(e); }
    }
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
