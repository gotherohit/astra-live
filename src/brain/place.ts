import type { FocusInfo } from '../driver/uia-win32';

/**
 * Where the keys will land. Decides what the Delete key would do there:
 * - text, cell: letters or cells, and Ctrl+Z brings them back
 * - canvas: a clip, a layer or a shape in an editor that has Undo
 * - items: files, emails or other records
 * - unknown: cannot tell, so it is treated like items
 */
export type Place = 'text' | 'cell' | 'canvas' | 'items' | 'terminal' | 'password' | 'unknown';

const TYPE = {
  custom: 50025, dataGrid: 50028, dataItem: 50029, document: 50030, edit: 50004, group: 50026,
  image: 50006, list: 50008, listItem: 50007, pane: 50033, table: 50036, tree: 50023, treeItem: 50024, window: 50032
} as const;
const ITEMS: ReadonlySet<number> = new Set([
  TYPE.dataGrid, TYPE.dataItem, TYPE.list, TYPE.listItem, TYPE.table, TYPE.tree, TYPE.treeItem
]);
const CANVAS: ReadonlySet<number> = new Set([TYPE.custom, TYPE.group, TYPE.image, TYPE.pane, TYPE.window]);

const TERMINAL_APP = /^(windowsterminal|openconsole|conhost|cmd|powershell|pwsh|wsl|bash|mintty|alacritty|wezterm-gui|putty|conemu\w*|hyper)\.exe$/i;
const TERMINAL_CLASS = /^(ConsoleWindowClass|TermControl|CASCADIA_HOSTING_WINDOW_CLASS)$/i;
const TERMINAL_NAME = /^terminal\b/i;
/** Deleting here removes real files or messages, whatever has the keyboard. */
const RECORDS_APP = /^(explorer|outlook|olk|hxoutlook|thunderbird|7zfm|winrar|totalcmd\w*)\.exe$/i;
const WEB_CLASS = /^(Chrome_|Mozilla|Internet Explorer_Server)/i;
const BROWSER_APP = /^(chrome|msedge|firefox|brave|opera|vivaldi|arc|comet|msedgewebview2)\.exe$/i;

export function placeOf(focus: FocusInfo | null, appHasUndo: boolean): Place {
  if (!focus) return 'unknown';
  if (focus.password) return 'password';
  if (TERMINAL_APP.test(focus.app) || TERMINAL_CLASS.test(focus.className) || TERMINAL_NAME.test(focus.name)) {
    return 'terminal';
  }
  const web = BROWSER_APP.test(focus.app) || WEB_CLASS.test(focus.className);
  if (focus.type === TYPE.edit) return focus.readOnly === true ? 'unknown' : 'text';
  if (focus.type === TYPE.document) {
    // A web page is a document too, and Delete there can remove an email.
    if (focus.readOnly === true || RECORDS_APP.test(focus.app)) return 'unknown';
    return web ? 'unknown' : 'text';
  }
  if (/cell/i.test(focus.className) && /^excel\.exe$/i.test(focus.app)) return 'cell';
  if (ITEMS.has(focus.type) || RECORDS_APP.test(focus.app)) return 'items';
  return !web && appHasUndo && CANVAS.has(focus.type) ? 'canvas' : 'unknown';
}
