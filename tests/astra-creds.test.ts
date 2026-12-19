import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { loadAstraCredentials, saveLiveConfig } from '../src/config/astra-creds';

const tempDirs: string[] = [];

function makeTempAstraDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'astra-live-test-'));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!;
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

describe('Astra companion credential loader', () => {
  it('reads existing keys from ~/.astra/astra-cred.json read-only', () => {
    const dir = makeTempAstraDir();
    fs.writeFileSync(
      path.join(dir, 'astra-cred.json'),
      JSON.stringify({ providers: { gemini: { apiKey: 'gem-test-key' } } }),
      'utf8'
    );

    const creds = loadAstraCredentials({ astraDir: dir, env: {} });
    expect(creds.geminiApiKey).toBe('gem-test-key');
    expect(creds.geminiSource).toBe('astra-cred');
    expect(creds.preferredProvider).toBe('gemini');
    expect(creds.openaiApiKey).toBeNull();
  });

  it('prefers env vars over file configs and saves live overrides without touching astra-cred.json', () => {
    const dir = makeTempAstraDir();
    const credPath = path.join(dir, 'astra-cred.json');
    const originalCred = JSON.stringify({ openaiApiKey: 'oai-from-astra' });
    fs.writeFileSync(credPath, originalCred, 'utf8');

    saveLiveConfig({ geminiApiKey: 'gem-live-key', preferredProvider: 'gemini' }, dir);

    // Ensure astra-cred.json was NOT modified
    expect(fs.readFileSync(credPath, 'utf8')).toBe(originalCred);

    const fromFiles = loadAstraCredentials({ astraDir: dir, env: {} });
    expect(fromFiles.geminiApiKey).toBe('gem-live-key');
    expect(fromFiles.geminiSource).toBe('live-config');
    expect(fromFiles.openaiApiKey).toBe('oai-from-astra');
    expect(fromFiles.openaiSource).toBe('astra-cred');

    const fromEnv = loadAstraCredentials({
      astraDir: dir,
      env: { OPENAI_API_KEY: 'oai-env-key' }
    });
    expect(fromEnv.openaiApiKey).toBe('oai-env-key');
    expect(fromEnv.openaiSource).toBe('env');
  });
});
