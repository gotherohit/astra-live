import type * as childProcess from 'node:child_process';
import { EventEmitter } from 'node:events';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { afterEach, expect, it, vi } from 'vitest';

const spawnMock = vi.hoisted(() => vi.fn());
const openPath = vi.hoisted(() => vi.fn(async () => ''));
vi.mock('node:child_process', async (load) => ({ ...(await load<typeof childProcess>()), spawn: spawnMock }));
vi.mock('electron', () => ({ app: { getVersion: () => '0.0.1' }, shell: { openPath, openExternal: vi.fn() } }));

import { UpdateManager } from '../src/main/updater';

const file = path.join(os.tmpdir(), 'Astra-Live-Setup-99.0.0-test.exe');

/** A child process that starts, or does not. */
function child(event: 'spawn' | 'error') {
  const c = Object.assign(new EventEmitter(), { unref: vi.fn() });
  setImmediate(() => c.emit(event, new Error('blocked')));
  return c;
}

async function update() {
  vi.stubGlobal('fetch', async (url: string) =>
    url.includes('api.github.com')
      ? Response.json([{ tag_name: 'v99.0.0-test', assets: [{ name: 'a.exe', browser_download_url: 'https://x/a.exe' }] }])
      : new Response('installer')
  );
  const updater = new UpdateManager('0.0.1');
  await updater.checkForUpdates();
  return updater.downloadAndLaunch(() => {});
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.clearAllMocks();
  fs.rmSync(file, { force: true });
});

it('starts the installer as an update, so it does not ask to close Astra Live', async () => {
  const c = child('spawn');
  spawnMock.mockReturnValueOnce(c);
  expect(await update()).toEqual({ launched: true });
  expect(spawnMock).toHaveBeenCalledWith(file, ['--updated'], expect.objectContaining({ detached: true }));
  expect(c.unref).toHaveBeenCalled();
  expect(openPath).not.toHaveBeenCalled();
});

it('opens the installer the ordinary way when that fails', async () => {
  spawnMock.mockImplementationOnce(() => child('error'));
  expect(await update()).toEqual({ launched: true });
  expect(openPath).toHaveBeenCalledWith(file);
});
