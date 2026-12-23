import { spawn } from 'node:child_process';

export interface InstalledApp {
  /** As the Start menu shows it, in the user's language. */
  name: string;
  /** What Windows calls it; opens it through the Apps folder. */
  id: string;
}

const LIST_COMMAND =
  '[Console]::OutputEncoding=[Text.Encoding]::UTF8; Get-StartApps | Select-Object Name,AppID | ConvertTo-Json -Compress';
const READ_TIMEOUT_MS = 15000;
/** A miss reads the list again, because the app may be new, but not every time. */
const REREAD_MS = 20000;

/** Start menu entries that are not the app itself. */
const NOT_THE_APP = /\b(?:uninstall|manuals?|documentation|docs|website|release notes|readme|faqs?|help|on the web|installer|setup|troubleshooter)\b/i;
const LINK = /^https?:|\.(?:url|html?|pdf|txt|chm|msi)$/i;
/** Entries that change something as soon as they open. */
const CHANGES_THINGS = /\b(?:uninstall|install|reset|remove|stop|recovery|cleanup|update)\b/i;
const FILLER = new Set(['the', 'a', 'my', 'app', 'apps', 'application', 'program', 'software', 'desktop']);
const MAKERS = new Set(['microsoft', 'ms', 'adobe', 'google', 'apple']);

function words(text: string): string[] {
  return text
    .normalize('NFKD')
    .toLowerCase()
    .replace(/[®™©\u0300-\u036f]/g, '')
    .replace(/[^\p{L}\p{N}+#]+/gu, ' ')
    .trim()
    .split(' ')
    .filter(Boolean);
}

/** The name people say: without the maker, the version and what is in brackets. */
export function everydayName(name: string): string {
  const all = words(name.replace(/\([^)]*\)/g, ' '));
  const short = all.filter((w) => !FILLER.has(w) && !MAKERS.has(w) && !/^v?\d+$|^r\d{4}[ab]$|^v\d+r\d+$/.test(w));
  return (short.length > 0 ? short : all).join(' ');
}

const version = (name: string): number => Math.max(0, ...(name.replace(/\([^)]*\)/g, '').match(/\d+(?:\.\d+)?/g) ?? []).map(Number).filter((n) => n < 3000));

function oneLetterOff(a: string, b: string): boolean {
  if (Math.abs(a.length - b.length) > 1 || Math.min(a.length, b.length) < 5) return false;
  let i = 0;
  while (i < a.length && a[i] === b[i]) i++;
  let j = 0;
  while (j < Math.min(a.length, b.length) - i && a.at(-1 - j) === b.at(-1 - j)) j++;
  return Math.max(a.length, b.length) - i - j <= 1;
}

/** Do the wanted words appear in this order? "vs" stands for "Visual Studio", "power" for "PowerPoint". */
function follows(wanted: string[], name: string[]): boolean {
  let at = 0;
  for (const word of wanted) {
    let next = -1;
    for (let i = at; i < name.length && next < 0; i++) {
      const initials = name.slice(i, i + word.length).map((w) => w[0]).join('');
      if (name[i] === word || (word.length >= 3 && name[i].startsWith(word))) next = i + 1;
      else if (word.length === 2 && initials === word) next = i + 2;
    }
    if (next < 0) return false;
    at = next;
  }
  return true;
}

export interface AppMatch {
  app: InstalledApp | null;
  /** The name is what was asked for, not merely the closest one. */
  sure: boolean;
  /** Names worth offering when nothing fits, or when several do. */
  similar: string[];
}

export function matchInstalledApp(request: string, apps: InstalledApp[]): AppMatch {
  const asked = words(request);
  const usable = apps.filter((a) => !LINK.test(a.id) && (!NOT_THE_APP.test(a.name) || NOT_THE_APP.test(request)));
  const none: AppMatch = { app: null, sure: false, similar: [] };
  if (asked.length === 0) return none;
  const joined = asked.join('');
  const everyday = everydayName(request);
  const tight = everyday.replace(/ /g, '');
  const newest = (list: InstalledApp[]) => [...list].sort((a, b) => version(b.name) - version(a.name))[0];

  const exact = usable.filter((a) => words(a.name).join('') === joined);
  if (exact.length > 0) return { app: exact[0], sure: true, similar: [] };
  // A version that was asked for must be the one that opens.
  const numbers = asked.filter((w) => /^\d+$/.test(w));
  const plain = usable.filter(
    (a) => everydayName(a.name).replace(/ /g, '') === tight && numbers.every((n) => words(a.name).includes(n))
  );
  if (plain.length > 0) {
    // "Outlook" is Outlook, not "Outlook (classic)".
    const bare = plain.filter((a) => !a.name.includes('('));
    return { app: newest(bare.length > 0 ? bare : plain), sure: true, similar: [] };
  }

  const wanted = everyday.split(' ');
  const partly = usable
    .filter((a) => follows(wanted, words(a.name)) && numbers.every((n) => words(a.name).includes(n)))
    .map((a) => ({ a, whole: wanted.every((w) => words(a.name).includes(w)), extra: everydayName(a.name).split(' ').length }))
    .sort((x, y) => Number(y.whole) - Number(x.whole) || x.extra - y.extra);
  if (partly.length > 0) {
    const best = partly.filter((p) => p.extra === partly[0].extra && p.whole === partly[0].whole).map((p) => p.a);
    if (new Set(best.map((a) => everydayName(a.name))).size === 1) return { app: newest(best), sure: false, similar: [] };
    return { ...none, similar: partly.slice(0, 6).map((p) => p.a.name) };
  }
  const misheard = usable.filter((a) => oneLetterOff(everydayName(a.name).replace(/ /g, ''), tight));
  if (misheard.length === 1) return { app: misheard[0], sure: false, similar: [] };
  const shared = usable.filter((a) => {
    const name = words(a.name);
    return wanted.some((w) => w.length >= 3 && name.some((n) => n.startsWith(w) || oneLetterOff(n, w)));
  });
  return { ...none, similar: [...misheard, ...shared].slice(0, 6).map((a) => a.name) };
}

/** Does this window belong to an app with one of these names? A document or web page about it does not. */
export function isWindowOf(title: string, names: string[]): boolean {
  const parts = title.split(/\s[-–—|]\s/).map((p) => words(p).join(' '));
  const last = parts[parts.length - 1];
  return names
    .map((n) => words(n).join(' '))
    .filter(Boolean)
    .some((n) => parts.includes(n) || ` ${last} `.includes(` ${n} `));
}

function readStartMenu(): Promise<InstalledApp[]> {
  return new Promise((resolve, reject) => {
    const child = spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', LIST_COMMAND], {
      windowsHide: true,
      stdio: ['ignore', 'pipe', 'ignore'],
      timeout: READ_TIMEOUT_MS
    });
    const chunks: Buffer[] = [];
    child.stdout.on('data', (d: Buffer) => chunks.push(d));
    child.once('error', reject);
    child.once('close', () => {
      try {
        const raw = JSON.parse(Buffer.concat(chunks).toString('utf8').replace(/^\uFEFF/, '')) as unknown;
        const apps = (Array.isArray(raw) ? raw : [raw])
          .map((e) => ({ name: String((e as { Name?: unknown }).Name ?? ''), id: String((e as { AppID?: unknown }).AppID ?? '') }))
          .filter((a) => a.name && a.id);
        if (apps.length === 0) throw new Error('empty list');
        resolve(apps);
      } catch (error) {
        reject(error instanceof Error ? error : new Error(String(error)));
      }
    });
  });
}

/** The apps in the Start menu, read in the background and kept. */
export class InstalledApps {
  private apps: InstalledApp[] = [];
  private readAt = 0;
  private reading: Promise<void> | null = null;

  constructor(private readonly read: () => Promise<InstalledApp[]> = readStartMenu) {}

  /** Starts reading, so that the list is there when it is needed. */
  warm(): Promise<void> {
    this.reading ??= this.read()
      .then((apps) => {
        this.apps = apps;
        this.readAt = Date.now();
      })
      .catch((error) => console.warn('[Apps] Could not read the Start menu:', error instanceof Error ? error.message : error))
      .finally(() => (this.reading = null));
    return this.reading;
  }

  isKnown(): boolean {
    return this.apps.length > 0;
  }

  async find(request: string): Promise<AppMatch> {
    if (!this.isKnown()) await this.warm();
    const match = matchInstalledApp(request, this.apps);
    if (match.sure || Date.now() - this.readAt < REREAD_MS) return match;
    await this.warm();
    return matchInstalledApp(request, this.apps);
  }

  /** For opening without a model: only a name that fits exactly, of something harmless to open. */
  exactName(request: string): string | null {
    const { app, sure } = matchInstalledApp(request, this.apps);
    return app && sure && !CHANGES_THINGS.test(app.name) ? app.name : null;
  }
}

export const installedApps = new InstalledApps();
