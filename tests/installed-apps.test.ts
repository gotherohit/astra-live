import { afterEach, describe, expect, it, vi } from 'vitest';
import { matchFastLocalIntent } from '../src/brain/fast-intent';
import { InstalledApps, installedApps, isWindowOf, matchInstalledApp } from '../src/driver/installed-apps';

const apps = [
  'Excel', 'PowerPoint', 'Word', 'Outlook', 'Outlook (classic)', 'Paint', 'Notepad', 'Notepad++', 'Obsidian', 'OBS Studio', 'Zoom', 'Uninstall Zoom',
  'Adobe Premiere Pro 2026', 'Adobe Premiere Pro 2027', 'Visual Studio Code', 'Visual Studio Installer', 'Snipping Tool',
  'Python 3.13 (64-bit)', 'Python 3.14', 'Git Bash', 'Git GUI', 'Reset Spyder Settings', 'Spyder', 'Intel® Graphics Command Center', 'Bloc de notas'
].map((name) => ({ name, id: `id.${name}` }));
apps.push({ name: 'Node.js website', id: 'https://nodejs.org/' });
const open = (request: string) => matchInstalledApp(request, apps).app?.name ?? null;

describe('finding an installed app by what people call it', () => {
  it.each([
    ['excel', 'Excel'], ['Microsoft Excel', 'Excel'], ['the excel app', 'Excel'], ['power point', 'PowerPoint'], ['MS PowerPoint', 'PowerPoint'],
    ['outlook', 'Outlook'], ['outlook classic', 'Outlook (classic)'], ['premiere pro', 'Adobe Premiere Pro 2027'], ['premiere pro 2026', 'Adobe Premiere Pro 2026'],
    ['obs', 'OBS Studio'], ['vs code', 'Visual Studio Code'], ['snipping', 'Snipping Tool'], ['zoom', 'Zoom'], ['uninstall zoom', 'Uninstall Zoom'],
    ['notepad++', 'Notepad++'], ['notepad', 'Notepad'], ['python', 'Python 3.14'], ['excell', 'Excel'], ['intel graphics', 'Intel® Graphics Command Center'],
    ['bloc de notas', 'Bloc de notas']
  ])('%s opens %s', (request, name) => expect(open(request)).toBe(name));

  it('does not open something else when the app is missing', () => {
    for (const name of ['photoshop', 'paint 3d', 'node', '', 'word press', 'visual studio 2022']) expect(open(name)).toBeNull();
  });

  it('offers a choice when several fit', () => {
    expect(matchInstalledApp('git', apps)).toMatchObject({ app: null, similar: ['Git Bash', 'Git GUI'] });
  });
});

describe('the window of an app', () => {
  it('is not a page or a document about it', () => {
    expect(isWindowOf('Book1 - Excel', ['excel'])).toBe(true);
    expect(isWindowOf('Excel', ['excel'])).toBe(true);
    expect(isWindowOf('Adobe Premiere Pro 2027 - D:\\a.prproj', ['premiere pro', 'Adobe Premiere Pro 2027'])).toBe(true);
    expect(isWindowOf('Excel tips.docx - Word', ['excel'])).toBe(false);
    expect(isWindowOf('Learn Excel in 10 minutes - Google Chrome', ['excel'])).toBe(false);
  });
});

describe('the list', () => {
  it('is read again for an app that is new', async () => {
    vi.useFakeTimers();
    let list = [apps[0]];
    const known = new InstalledApps(async () => list);
    expect((await known.find('zoom')).app).toBeNull();
    list = apps;
    vi.advanceTimersByTime(60000);
    expect((await known.find('zoom')).app?.name).toBe('Zoom');
    vi.useRealTimers();
  });

  it('survives a list that cannot be read', async () => {
    const known = new InstalledApps(async () => {
      throw new Error('blocked');
    });
    expect((await known.find('zoom')).app).toBeNull();
    expect(known.isKnown()).toBe(false);
  });
});

describe('opening without a model', () => {
  afterEach(() => Object.assign(installedApps, { apps: [] }));

  it('takes any installed app, but only by its name', () => {
    Object.assign(installedApps, { apps });
    expect(matchFastLocalIntent('Open Excel app')?.args).toEqual({ app_name: 'Excel' });
    expect(matchFastLocalIntent('open PowerPoint.')?.args).toEqual({ app_name: 'PowerPoint' });
    for (const text of ['open a new excel', 'open git', 'show word', 'open uninstall zoom', 'open reset spyder settings']) {
      expect(matchFastLocalIntent(text)).toBeNull();
    }
  });
});
