import { execFileSync } from 'node:child_process';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { loadAstraCredentials, saveLiveConfig } from '../src/config/astra-creds';

let dir: string;
const write = (name: string, data: unknown) => fs.writeFileSync(path.join(dir, name), JSON.stringify(data));
const load = (env: NodeJS.ProcessEnv = {}) => loadAstraCredentials({ astraDir: dir, env });

/** Encrypts the way Astra does it. */
function protect(values: string[]): string[] {
  const script =
    "Add-Type -AssemblyName System.Security; foreach($v in [Console]::In.ReadToEnd().Split(',')){ " +
    '[Convert]::ToBase64String([Security.Cryptography.ProtectedData]::Protect([Convert]::FromBase64String($v.Trim()),$null,\'CurrentUser\')) }';
  const input = values.map((v) => Buffer.from(v, 'utf8').toString('base64')).join(',');
  return execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', script], { input, encoding: 'utf8' })
    .trim()
    .split(/\r?\n/);
}

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'astra-live-keys-'));
});
afterEach(() => {
  vi.restoreAllMocks();
  fs.rmSync(dir, { recursive: true, force: true });
});

describe('keys that Astra keeps in secure storage', () => {
  it.runIf(process.platform === 'win32')(
    'are read, follow every switch of the mode, and leave Astra’s files alone',
    () => {
      const [google, openai] = protect(['fake-google-ü', 'fake-openai']);
      write('secure-keys.json', { google, openai });
      write('astra-cred.json', { providers: { openai: { apiKey: 'old-plain' }, groq: { apiKey: 'plain-groq' } } });
      const config = { keyStorage: 'keychain', providers: { groq: { credentialStorage: 'plain' } } };
      write('config.json', config);
      const before = ['secure-keys.json', 'astra-cred.json', 'config.json'].map((f) => fs.readFileSync(path.join(dir, f), 'utf8'));

      const secured = load();
      expect([secured.geminiApiKey, secured.geminiSource]).toEqual(['fake-google-ü', 'astra-secure']);
      expect([secured.openaiApiKey, secured.openaiSource]).toEqual(['fake-openai', 'astra-secure']);
      expect([secured.groqApiKey, secured.groqSource]).toEqual(['plain-groq', 'astra-cred']);
      expect(load({ OPENAI_API_KEY: 'from-env' }).openaiApiKey).toBe('from-env');

      saveLiveConfig({ openaiApiKey: 'typed-here' }, dir);
      expect([load().openaiApiKey, load().openaiSource]).toEqual(['typed-here', 'live-config']);
      expect(['secure-keys.json', 'astra-cred.json', 'config.json'].map((f) => fs.readFileSync(path.join(dir, f), 'utf8'))).toEqual(before);
      saveLiveConfig({ openaiApiKey: '' }, dir);

      write('config.json', { keyStorage: 'plain' });
      expect([load().openaiApiKey, load().openaiSource]).toEqual(['old-plain', 'astra-cred']);
      write('config.json', { keyStorage: 'plain', providers: { openai: { credentialStorage: 'keychain' } } });
      expect(load().openaiApiKey).toBe('fake-openai');
    },
    60_000 // PowerShell, used here to encrypt, can take many seconds to start on a build server
  );

  it('are missing, not replaced by an old plain copy, when they cannot be read', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    write('config.json', { keyStorage: 'keychain' });
    write('astra-cred.json', { providers: { openai: { apiKey: 'old-plain' } } });
    expect([load().openaiApiKey, load().openaiSource]).toEqual([null, 'none']);
    write('secure-keys.json', { openai: Buffer.from('not encrypted').toString('base64') });
    expect(load().openaiApiKey).toBeNull();
    fs.writeFileSync(path.join(dir, 'secure-keys.json'), '{ "openai": "SECRETBLOB" broken');
    expect(load().openaiApiKey).toBeNull();
    expect(JSON.stringify(warn.mock.calls)).not.toMatch(/SECRETBLOB|old-plain/);
  });
});
