import koffi from 'koffi';
import * as fs from 'node:fs';
import * as path from 'node:path';

/** What Astra calls the provider in its own files. */
const ASTRA_ID: Record<string, string> = {
  gemini: 'google',
  openai: 'openai',
  groq: 'groq',
  anthropic: 'anthropic',
  openrouter: 'openrouter'
};

const isObject = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);

type Decrypt = (data: Buffer) => string;

const CRYPTPROTECT_UI_FORBIDDEN = 0x1;
let windowsDecrypt: Decrypt | null = null;

/** The call behind .NET's ProtectedData.Unprotect for the current user, without starting PowerShell. */
function loadWindowsDecrypt(): Decrypt {
  const Blob = koffi.struct({ cbData: 'uint32_t', pbData: 'void *' });
  const unprotect = koffi
    .load('crypt32.dll')
    .func('__stdcall', 'CryptUnprotectData', 'int', [
      koffi.pointer(Blob),
      'void *',
      'void *',
      'void *',
      'void *',
      'uint32_t',
      koffi.out(koffi.pointer(Blob))
    ]);
  const localFree = koffi.load('kernel32.dll').func('__stdcall', 'LocalFree', 'void *', ['void *']);
  return (data) => {
    const out: { cbData?: number; pbData?: unknown } = {};
    const ok = unprotect({ cbData: data.length, pbData: data }, null, null, null, null, CRYPTPROTECT_UI_FORBIDDEN, out);
    if (!ok) throw new Error('Windows could not decrypt it');
    try {
      return Buffer.from(koffi.decode(out.pbData, 'uint8_t', out.cbData ?? 0) as Uint8Array).toString('utf8');
    } finally {
      localFree(out.pbData);
    }
  };
}

/**
 * Reads the keys that Astra keeps protected by Windows (`/keys secure` in Astra).
 * Read-only, and nothing is remembered: the user can switch the mode at any time.
 */
export class AstraSecureKeys {
  constructor(
    private readonly astraDir: string,
    private readonly astraCfg: Record<string, unknown> | null
  ) {}

  /** When true, Astra ignores astra-cred.json for this provider, and so must Astra Live. */
  isSecured(provider: string): boolean {
    const id = ASTRA_ID[provider];
    if (!id) return false;
    const providers = this.astraCfg?.providers;
    const own = isObject(providers) ? providers[id] : null;
    const mode = (isObject(own) ? own.credentialStorage : null) ?? this.astraCfg?.keyStorage ?? 'plain';
    return mode !== 'plain';
  }

  read(provider: string): string | null {
    if (process.platform !== 'win32') return null; // like the rest of Astra Live
    const id = ASTRA_ID[provider];
    try {
      const all: unknown = JSON.parse(fs.readFileSync(path.join(this.astraDir, 'secure-keys.json'), 'utf8'));
      const blob = isObject(all) ? all[id] : null;
      if (typeof blob !== 'string') return null;
      windowsDecrypt ??= loadWindowsDecrypt();
      return windowsDecrypt(Buffer.from(blob, 'base64')).trim() || null;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') {
        // The name only: some error messages quote the file.
        console.warn(`[Keys] Could not read the ${id} key that Astra keeps in secure storage.`);
      }
      return null;
    }
  }
}
