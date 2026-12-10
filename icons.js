// Icônes de l'éditeur : SVG au trait, 20 × 20, qui prennent la couleur du texte.

const stroke = (body) => `<svg viewBox="0 0 20 20" width="20" height="20" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${body}</svg>`;
const dot = (x, y) => `<circle cx="${x}" cy="${y}" r="1.3" fill="currentColor" stroke="none"/>`;
const digit = (text, y) => `<text x="2.2" y="${y}" font-size="6" font-weight="700" font-family="system-ui, sans-serif" fill="currentColor" stroke="none">${text}</text>`;

export const ICONS = {
  back: stroke('<path d="M12 4 6 10l6 6"/>'),
  undo: stroke('<path d="M4 8h8a4 4 0 0 1 0 8H9"/><path d="M7 5 4 8l3 3"/>'),
  redo: stroke('<path d="M16 8H8a4 4 0 0 0 0 8h3"/><path d="m13 5 3 3-3 3"/>'),

  bold: stroke('<path stroke-width="2.2" d="M6 4h4.5a3 3 0 0 1 0 6H6zM6 10h5.5a3 3 0 0 1 0 6H6z"/>'),
  italic: stroke('<path d="M9 4h6M5 16h6M12 4 8 16"/>'),
  underline: stroke('<path d="M6 3.5v5a4 4 0 0 0 8 0v-5M5 17h10"/>'),
  grow: stroke('<path d="M2.5 16 7 5l4.5 11M4.2 12h5.6M15.5 5.5v6M12.5 8.5h6"/>'),
  shrink: stroke('<path d="M2.5 16 7 5l4.5 11M4.2 12h5.6M13 8.5h5"/>'),
  color: stroke('<path d="M5.5 12 10 2.5 14.5 12M7.3 8.5h5.4"/><rect class="swatch" x="3" y="14.5" width="14" height="3.5" rx="1" stroke="none"/>'),

  highlight: stroke('<path d="m6 11 6.5-7.5 3 2.6L9 13.6z"/><path d="m6 11-1.2 3.4L9 13.6"/><rect class="swatch-highlight" x="3" y="15.5" width="14" height="3" rx="1" stroke="none"/>'),
  fill: stroke('<path d="M9.5 3 4 8.5a1.4 1.4 0 0 0 0 2l3.5 3.5a1.4 1.4 0 0 0 2 0L15 8.5z"/><path d="M16.2 11.5s1.3 1.6 1.3 2.5a1.3 1.3 0 0 1-2.6 0c0-.9 1.3-2.5 1.3-2.5z" fill="currentColor" stroke="none"/><rect class="swatch-fill" x="3" y="15.8" width="14" height="2.7" rx="1" stroke="none"/>'),
  shapes: stroke('<rect x="2.5" y="8.5" width="9" height="9" rx="1"/><circle cx="13" cy="7" r="4.5"/>'),
  left: stroke('<path d="M3 4.5h14M3 8.2h9M3 11.9h14M3 15.6h9"/>'),
  center: stroke('<path d="M3 4.5h14M6 8.2h8M3 11.9h14M6 15.6h8"/>'),
  right: stroke('<path d="M3 4.5h14M8 8.2h9M3 11.9h14M8 15.6h9"/>'),
  justify: stroke('<path d="M3 4.5h14M3 8.2h14M3 11.9h14M3 15.6h14"/>'),
  bullets: stroke(`${dot(3.6, 5)}${dot(3.6, 10)}${dot(3.6, 15)}<path d="M8 5h9M8 10h9M8 15h9"/>`),
  numbers: stroke(`${digit('1', 7)}${digit('2', 12)}${digit('3', 17)}<path d="M8 5h9M8 10h9M8 15h9"/>`),

  table: stroke('<rect x="3" y="4" width="14" height="12" rx="1.5"/><path d="M3 8h14M3 12h14M8 4v12M12.5 4v12"/>'),
  rowAdd: stroke('<rect x="3" y="3" width="14" height="6" rx="1.2"/><path d="M8 3v6M12.5 3v6M10 12v6M7 15h6"/>'),
  colAdd: stroke('<rect x="3" y="3" width="6" height="14" rx="1.2"/><path d="M3 8h6M3 12.5h6M15 7v6M12 10h6"/>'),
  rowDelete: stroke('<rect x="3" y="3" width="14" height="6" rx="1.2"/><path d="M8 3v6M12.5 3v6M7.5 12.5l5 5M12.5 12.5l-5 5"/>'),
  colDelete: stroke('<rect x="3" y="3" width="6" height="14" rx="1.2"/><path d="M3 8h6M3 12.5h6M12.5 7.5l5 5M17.5 7.5l-5 5"/>'),
  merge: stroke('<rect x="3" y="5" width="14" height="10" rx="1.5"/><path d="M5 10h3.5M15 10h-3.5M7 8.2 8.8 10 7 11.8M13 8.2 11.2 10l1.8 1.8"/>'),

  line: stroke('<path d="M4 16 16 4"/>'),
  rect: stroke('<rect x="3.5" y="5" width="13" height="10" rx="1"/>'),
  ellipse: stroke('<ellipse cx="10" cy="10" rx="7" ry="5.5"/>'),
  textbox: stroke('<rect x="3" y="4" width="14" height="12" rx="1.5"/><path d="M7 8h6M10 8v5"/>'),
  pagebreak: stroke('<path d="M5 2.5v4h10v-4M5 17.5v-4h10v4"/><path stroke-dasharray="1.6 2.4" d="M2.5 10h15"/>'),

  zoomOut: stroke('<circle cx="9" cy="9" r="5.5"/><path d="m13 13 4 4M6.5 9h5"/>'),
  zoomIn: stroke('<circle cx="9" cy="9" r="5.5"/><path d="m13 13 4 4M6.5 9h5M9 6.5v5"/>'),
  fitWidth: stroke('<path d="M2.5 4v12M17.5 4v12M5.5 10h9M8 7.5 5.5 10 8 12.5M12 7.5l2.5 2.5-2.5 2.5"/>'),

  pencil: stroke('<path d="m4 16 .8-3.6L13.2 4 16 6.8l-8.4 8.4z"/><path d="m11.5 5.7 2.8 2.8"/>'),
  fonts: stroke('<path d="M2.5 15 6.5 5l4 10M4 11.5h5"/><path d="M17 15v-4.5a2 2 0 0 0-3.6-1.2M17 12.5h-2.2a1.5 1.5 0 0 0 0 3c1 0 2.2-.8 2.2-2"/>'),
  pdf: stroke('<path d="M6 2.5h5.5L15 6v11.5H6z"/><path d="M11.5 2.5V6H15M10.5 9v5M8.3 12l2.2 2.2 2.2-2.2"/>'),
  save: stroke('<path d="M4 4h9.5L16 6.5V16H4z"/><path d="M7 4v3.5h5V4M7 16v-4.5h6V16"/>'),
  check: stroke('<path d="m4.5 10.5 3.5 3.5 7.5-8"/>'),
  close: stroke('<path d="m5.5 5.5 9 9M14.5 5.5l-9 9"/>'),
  folder: stroke('<path d="M2.5 6.5v8a1.5 1.5 0 0 0 1.5 1.5h12a1.5 1.5 0 0 0 1.5-1.5V8A1.5 1.5 0 0 0 16 6.5h-5.5L8.8 4.5H4A1.5 1.5 0 0 0 2.5 6z"/>'),
  doc: stroke('<path d="M5 2.5h6.5L15 6v11.5H5z"/><path d="M11.5 2.5V6H15M7.5 9.5h5M7.5 12h5M7.5 14.5h3"/>'),
  sheet: stroke('<path d="M5 2.5h6.5L15 6v11.5H5z"/><path d="M11.5 2.5V6H15M7.5 9.5h5v5h-5zM7.5 12h5M10 9.5v5"/>'),
  drawing: stroke('<path d="M5 2.5h6.5L15 6v11.5H5z"/><path d="M11.5 2.5V6H15"/><circle cx="9" cy="11.5" r="2"/><path d="m10.5 14.5 2-3 1 3z"/>'),
  slides: stroke('<path d="M5 2.5h6.5L15 6v11.5H5z"/><path d="M11.5 2.5V6H15"/><rect x="7.5" y="9.5" width="5" height="3.5" rx=".5"/>'),
  caret: stroke('<path d="m6 8 4 4 4-4"/>'),
  copy: stroke('<rect x="7" y="7" width="9.5" height="9.5" rx="1.5"/><path d="M13 4.5V4a1.5 1.5 0 0 0-1.5-1.5H5A1.5 1.5 0 0 0 3.500 4v6.500A1.5 1.5 0 0 0 5 12h.5"/>'),
  link: stroke('<path d="M8.5 11.5a3 3 0 0 0 4.2 0l3-3a3 3 0 0 0-4.200-4.200l-1 1M11.5 8.5a3 3 0 0 0-4.200 0l-3 3a3 3 0 0 0 4.200 4.200l1-1"/>'),
  cloud: stroke('<path d="M6 15.5a3.5 3.5 0 0 1-.5-6.960 4.500 4.500 0 0 1 8.800-.9A3.900 3.900 0 0 1 14.500 15.500z"/><path d="M10 13.500v-4M8.300 11l1.700-1.700 1.700 1.700"/>'),
  fullscreen: stroke('<path d="M4 8V4h4M16 8V4h-4M4 12v4h4M16 12v4h-4"/>'),
  plus: stroke('<path stroke-width="2" d="M10 4v12M4 10h12"/>'),
  search: stroke('<circle cx="9" cy="9" r="5.5"/><path d="m13 13 4 4"/>'),
  forward: stroke('<path d="m8 4 6 6-6 6"/>'),
  home: stroke('<path d="M3.500 9.500 10 4l6.500 5.500V16a.5.5 0 0 1-.5.5h-3.500v-4.500h-5v4.500H4a.5.5 0 0 1-.5-.5z"/>'),
  computer: stroke('<rect x="2.500" y="4" width="15" height="9.500" rx="1.500"/><path d="M7 16.500h6M10 13.500v3"/>'),
  drive: stroke('<path d="M7.200 3.500h5.600l5 8.500-2.800 4.500H5L2.200 12z"/><path d="M7.200 3.500 12.800 12H2.200M12.800 3.500 7.500 12M17.800 12H12.800"/>'),
  people: stroke('<circle cx="7.500" cy="7.500" r="2.500"/><path d="M2.500 16c.4-2.700 2.400-4 5-4s4.600 1.300 5 4M13 5.200a2.500 2.500 0 0 1 0 4.600M14.500 12.300c1.700.5 2.700 1.800 3 3.700"/>'),
  star: stroke('<path d="m10 3 2.100 4.400 4.900.7-3.500 3.400.8 4.800L10 14l-4.300 2.300.8-4.800L3 8.100l4.900-.7z"/>'),
  clock: stroke('<circle cx="10" cy="10" r="7"/><path d="M10 6v4.300l2.700 1.700"/>'),
  folderPlus: stroke('<path d="M2.500 6.500v8a1.500 1.500 0 0 0 1.500 1.500h12a1.500 1.500 0 0 0 1.500-1.500V8A1.500 1.500 0 0 0 16 6.500h-5.500L8.800 4.500H4A1.500 1.500 0 0 0 2.500 6zM10 9.500v4M8 11.500h4"/>'),
  template: stroke('<rect x="3.500" y="3" width="13" height="14" rx="1.500"/><path d="M3.500 7.500h13M8 7.500V17"/>'),
  panels: stroke('<rect x="3" y="3.5" width="14" height="13" rx="1.5"/><path d="M3 7.5h14M7.5 7.5v9"/>'),
};
