import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import * as childProcess from 'node:child_process';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { AntigravityCliBrain, findAgyCli, removeFolder } from '../src/brain/vision-brain';

vi.mock('node:child_process', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:child_process')>();
  return { ...actual, spawn: vi.fn(actual.spawn) };
});

const isWin = process.platform === 'win32';
const spawnMock = vi.mocked(childProcess.spawn);

/** The private launch step, called directly so the untrusted text is on the first line. */
type Invoker = { invokeAgy(prompt: string, signal: AbortSignal, folder: string): Promise<string> };
const invoke = (brain: AntigravityCliBrain, prompt: string): Promise<string> =>
  (brain as unknown as Invoker).invokeAgy(prompt, new AbortController().signal, os.tmpdir());

describe('Antigravity CLI launch', () => {
  let dir: string;
  let marker: string;

  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'astra-agy-'));
    marker = path.join(dir, 'injected.txt');
    // Only the temp folder and cmd.exe are reachable, so a real `agy` can never run.
    vi.stubEnv('PATH', isWin ? `${dir};${process.env.SystemRoot}\\System32` : dir);
    vi.stubEnv('LOCALAPPDATA', dir);
    spawnMock.mockClear();
  });

  afterEach(() => {
    vi.unstubAllEnvs();
    fs.rmSync(dir, { recursive: true, force: true });
  });

  // Both forms: cmd.exe treats `&` differently inside and outside double quotes.
  const payloads = (): string[] => [
    `Window: x & echo injected>${marker} & rem `,
    `Window: x" & echo injected>${marker} & rem "`
  ];

  it.runIf(isWin)('never runs commands hidden in the prompt through an agy.cmd shim', async () => {
    fs.writeFileSync(path.join(dir, 'agy.cmd'), '@echo off\r\necho {"done":true}\r\n');
    for (const prompt of payloads()) {
      await invoke(new AntigravityCliBrain(), prompt).catch(() => undefined);
      expect(fs.existsSync(marker)).toBe(false);
    }
  });

  it('takes the answer even if the program stays open, from a folder it may read, and cleans up', async () => {
    const stub = path.join(dir, 'stub.cjs');
    fs.writeFileSync(
      stub,
      `const a = process.argv; const folder = a[a.indexOf('--add-dir') + 1];
       const seen = require('fs').readdirSync(folder).join();
       const known = a[3].includes('- press_hotkey:') && a[3].includes(folder);
       console.log(JSON.stringify({ response: JSON.stringify({ done: true, summary: [folder, seen, known].join('|') }) }));
       setInterval(() => {}, 1000);`
    );
    const { spawn } = await vi.importActual<typeof import('node:child_process')>('node:child_process');
    spawnMock.mockImplementationOnce(((program: string, args: string[], options: object) =>
      spawn(program, [stub, ...args], options)) as unknown as typeof childProcess.spawn);
    const frame = { jpegBase64: 'eA==' } as never;
    const said = await new AntigravityCliBrain(() => process.execPath).runGoal(
      'x',
      { captureObservation: async () => ({ frame, contextText: '' }), onStatus: () => {}, executeTool: vi.fn() },
      new AbortController().signal
    );
    const [folder, seen, known] = said.split('|');
    expect([seen, known]).toEqual(['screen.jpg', 'true']);
    await vi.waitFor(() => expect(fs.existsSync(folder)).toBe(false), 5000);
  });

  it('keeps trying to delete a folder that a program still holds', async () => {
    const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'astra-live-held-'));
    fs.writeFileSync(path.join(folder, 'screen.jpg'), 'x');
    const { spawn } = await vi.importActual<typeof import('node:child_process')>('node:child_process');
    const holder = spawn(process.execPath, ['-e', 'console.log(1); setTimeout(() => {}, 700)'], { cwd: folder });
    await new Promise((resolve) => holder.stdout.once('data', resolve));
    await removeFolder(folder);
    expect(fs.existsSync(folder)).toBe(false);
  });

  it('passes the whole prompt to the program as one literal argument', async () => {
    // Node stands in for agy: a preloaded script reports the arguments it was given.
    const stub = path.join(dir, 'stub.cjs');
    fs.writeFileSync(stub, 'console.log(JSON.stringify(process.argv.slice(2)));');
    const { spawn } = await vi.importActual<typeof import('node:child_process')>('node:child_process');
    for (const payload of payloads()) {
      const prompt = `${payload}\nsecond line %PATH% ^ | < > \\" 'é’`;
      spawnMock.mockImplementationOnce(((program: string, args: string[], options: object) =>
        spawn(program, [stub, ...args], options)) as unknown as typeof childProcess.spawn);

      const out = await invoke(new AntigravityCliBrain(() => process.execPath), prompt);

      expect(JSON.parse(out)).toEqual(['-p', prompt, '--output-format', 'json', '--effort', 'low', '--add-dir', os.tmpdir()]);
      expect(spawnMock.mock.lastCall?.[2]?.shell).toBe(false);
      expect(fs.existsSync(marker)).toBe(false);
    }
  });

  it('finds only the native program, by absolute path', async () => {
    fs.writeFileSync(path.join(dir, 'agy.cmd'), '');
    expect(findAgyCli()).toBeNull();
    await expect(invoke(new AntigravityCliBrain(), 'hi')).rejects.toThrow(/not found/);

    const program = path.join(dir, isWin ? 'agy.exe' : 'agy');
    fs.writeFileSync(program, '');
    expect(findAgyCli()).toBe(program);
  });

  it.runIf(isWin)('finds the default install folder when PATH does not list it', () => {
    const program = path.join(dir, 'agy', 'bin', 'agy.exe');
    fs.mkdirSync(path.dirname(program), { recursive: true });
    fs.writeFileSync(program, '');
    expect(findAgyCli()).toBe(program);
  });
});
