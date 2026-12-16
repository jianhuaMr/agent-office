/**
 * Deliverables (docs/OFFICE.md §2): what kind of thing a finished turn left on the desk, and
 * which files the app may open with their default application. Owned by the architect.
 * Pure functions, no Electron / DOM / Node APIs.
 */

/** What lies on the desk: a file kind, or a sticky note for a text-only answer. */
export type DeliveryKind = 'sheet' | 'doc' | 'slides' | 'image' | 'code' | 'note';
export type FileKind = Exclude<DeliveryKind, 'note'>;

/** A verified file written successfully during the turn (absolute path). */
export interface DeliveryItem {
  path: string;
  /** basename */
  name: string;
  kind: FileKind;
}

const EXT_KIND: Record<string, FileKind> = {
  // sheets: green folder
  xlsx: 'sheet',
  xlsm: 'sheet',
  xls: 'sheet',
  csv: 'sheet',
  tsv: 'sheet',
  ods: 'sheet',
  numbers: 'sheet',
  // documents: blue document
  docx: 'doc',
  doc: 'doc',
  docm: 'doc',
  md: 'doc',
  markdown: 'doc',
  txt: 'doc',
  rtf: 'doc',
  odt: 'doc',
  pages: 'doc',
  pdf: 'doc',
  // slides: orange binder
  pptx: 'slides',
  pptm: 'slides',
  ppt: 'slides',
  key: 'slides',
  odp: 'slides',
  // images: picture frame
  png: 'image',
  jpg: 'image',
  jpeg: 'image',
  gif: 'image',
  webp: 'image',
  svg: 'image',
  bmp: 'image'
};

/** Extensions that may be opened with the default application from a delivery card. Everything
 *  else (code, scripts, executables, HTML, SVG, macro-enabled Office files) is only revealed in
 *  its folder: opening it could run code. */
const OPENABLE = new Set([
  'xlsx',
  'xls',
  'csv',
  'tsv',
  'ods',
  'numbers',
  'docx',
  'doc',
  'md',
  'markdown',
  'txt',
  'rtf',
  'odt',
  'pages',
  'pdf',
  'pptx',
  'ppt',
  'key',
  'odp',
  'png',
  'jpg',
  'jpeg',
  'gif',
  'webp',
  'bmp'
]);

function extOf(path: string): string {
  const base = path.split(/[\\/]/).pop() ?? '';
  const dot = base.lastIndexOf('.');
  return dot > 0 ? base.slice(dot + 1).toLowerCase() : '';
}

export function deliveryKindOf(path: string): FileKind {
  return EXT_KIND[extOf(path)] ?? 'code';
}

export function canOpenWithDefaultApp(path: string): boolean {
  return OPENABLE.has(extOf(path));
}

/** Desk object priority when a turn wrote several kinds of files. */
export const KIND_PRIORITY: readonly FileKind[] = ['sheet', 'doc', 'slides', 'image', 'code'];

/** The object that represents a delivery on the desk: the highest-priority file kind, or a note. */
export function primaryKind(items: readonly DeliveryItem[] | undefined): DeliveryKind {
  if (!items || items.length === 0) return 'note';
  for (const k of KIND_PRIORITY) if (items.some((i) => i.kind === k)) return k;
  return 'code';
}
