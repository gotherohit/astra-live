import { spawn, type ChildProcess } from 'node:child_process';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import * as zlib from 'node:zlib';
import type { ResolvedCredentials } from '../config/astra-creds';
import { getDefaultAstraDir } from '../config/astra-creds';
import type {
  LocalWhisperStatus,
  SystemWhisperCheck,
  WhisperModelId
} from '../shared/types';

export const WHISPER_MODEL_CATALOG: Record<
  WhisperModelId,
  { fileName: string; url: string; sizeMb: number; ramMb: number; label: string }
> = {
  'tiny.en': {
    fileName: 'ggml-tiny.en.bin',
    url: 'https://huggingface.co/ggerganov/whisper.cpp/resolve/main/ggml-tiny.en.bin',
    sizeMb: 75,
    ramMb: 300,
    label: 'Tiny (75 MB · Fastest)'
  },
  'base.en': {
    fileName: 'ggml-base.en.bin',
    url: 'https://huggingface.co/ggerganov/whisper.cpp/resolve/main/ggml-base.en.bin',
    sizeMb: 142,
    ramMb: 500,
    label: 'Base (142 MB · Fast CPU · Recommended)'
  },
  'small.en': {
    fileName: 'ggml-small.en.bin',
    url: 'https://huggingface.co/ggerganov/whisper.cpp/resolve/main/ggml-small.en.bin',
    sizeMb: 466,
    ramMb: 1200,
    label: 'Small (466 MB · Slower on CPU)'
  },
  'large-v3-turbo-q5_0': {
    fileName: 'ggml-large-v3-turbo-q5_0.bin',
    url: 'https://huggingface.co/ggerganov/whisper.cpp/resolve/main/ggml-large-v3-turbo-q5_0.bin',
    sizeMb: 574,
    ramMb: 1100,
    label: 'Large-v3 Turbo Q5 (574 MB · GPU / Slow CPU)'
  }
};

export function checkSystemForWhisper(targetDir = getDefaultAstraDir()): SystemWhisperCheck {
  const totalRamGb = Math.round((os.totalmem() / 1024 ** 3) * 10) / 10;
  const cpuCores = os.cpus()?.length || 4;
  const arch = process.arch;

  let freeDiskGb: number | null = null;
  try {
    let probePath = targetDir;
    while (probePath && !fs.existsSync(probePath)) {
      const parent = path.dirname(probePath);
      if (parent === probePath) break;
      probePath = parent;
    }
    const stat = fs.statfsSync(fs.existsSync(probePath) ? probePath : os.homedir());
    freeDiskGb = Math.round(((stat.bavail * stat.bsize) / 1024 ** 3) * 10) / 10;
  } catch {
    freeDiskGb = null;
  }

  let recommendedModel: WhisperModelId = 'base.en';
  if (totalRamGb < 6 || cpuCores <= 2) {
    recommendedModel = 'tiny.en';
  }

  const diskOk = freeDiskGb === null || freeDiskGb >= 1;
  const compatible = arch === 'x64' && totalRamGb >= 4 && diskOk;

  const driveRoot = path.parse(targetDir).root.replace(/\\+$/, '');
  const diskStr =
    freeDiskGb !== null
      ? `${freeDiskGb} GB free${driveRoot ? ` on ${driveRoot}` : ''}`
      : 'disk OK';
  const summary = `${totalRamGb} GB RAM · ${cpuCores} cores · ${diskStr}`;

  return {
    totalRamGb,
    cpuCores,
    freeDiskGb,
    arch,
    recommendedModel,
    compatible,
    summary
  };
}

/**
 * Pure Node.js ZIP extractor (STORE + DEFLATE) — zero PowerShell, zero extra deps.
 * Extracts matching files (e.g. whisper-server.exe and companion .dlls) into destDir.
 */
export function extractWhisperBinariesFromZip(zipBuf: Buffer, destDir: string): string[] {
  // Locate End of Central Directory (EOCD) signature 0x06054b50
  let eocdOffset = -1;
  const minOffset = Math.max(0, zipBuf.length - 65557);
  for (let i = zipBuf.length - 22; i >= minOffset; i--) {
    if (zipBuf.readUInt32LE(i) === 0x06054b50) {
      eocdOffset = i;
      break;
    }
  }
  if (eocdOffset < 0) {
    throw new Error('Invalid ZIP archive (missing EOCD)');
  }

  const totalEntries = zipBuf.readUInt16LE(eocdOffset + 10);
  const cdOffset = zipBuf.readUInt32LE(eocdOffset + 16);

  fs.mkdirSync(destDir, { recursive: true });
  const extracted: string[] = [];
  let cursor = cdOffset;

  for (let i = 0; i < totalEntries; i++) {
    if (cursor + 46 > zipBuf.length || zipBuf.readUInt32LE(cursor) !== 0x02014b50) {
      break;
    }
    const method = zipBuf.readUInt16LE(cursor + 10);
    const compressedSize = zipBuf.readUInt32LE(cursor + 20);
    const nameLen = zipBuf.readUInt16LE(cursor + 28);
    const extraLen = zipBuf.readUInt16LE(cursor + 30);
    const commentLen = zipBuf.readUInt16LE(cursor + 32);
    const localHeaderOffset = zipBuf.readUInt32LE(cursor + 42);
    const entryName = zipBuf.toString('utf8', cursor + 46, cursor + 46 + nameLen);
    cursor += 46 + nameLen + extraLen + commentLen;

    const baseName = path.basename(entryName);
    const lower = baseName.toLowerCase();
    const shouldExtract = lower === 'whisper-server.exe' || lower.endsWith('.dll');
    if (!shouldExtract) continue;

    if (
      localHeaderOffset + 30 > zipBuf.length ||
      zipBuf.readUInt32LE(localHeaderOffset) !== 0x04034b50
    ) {
      continue;
    }
    const localNameLen = zipBuf.readUInt16LE(localHeaderOffset + 26);
    const localExtraLen = zipBuf.readUInt16LE(localHeaderOffset + 28);
    const dataStart = localHeaderOffset + 30 + localNameLen + localExtraLen;
    const slice = zipBuf.subarray(dataStart, dataStart + compressedSize);

    let fileData: Buffer;
    if (method === 0) {
      fileData = slice;
    } else if (method === 8) {
      fileData = zlib.inflateRawSync(slice);
    } else {
      continue;
    }

    const outPath = path.join(destDir, baseName);
    fs.writeFileSync(outPath, fileData);
    extracted.push(outPath);
  }

  return extracted;
}

function findExistingFile(candidates: Array<string | null | undefined>): string | null {
  for (const c of candidates) {
    if (!c) continue;
    try {
      if (fs.existsSync(c) && fs.statSync(c).isFile()) {
        return c;
      }
    } catch {
      // ignore
    }
  }
  return null;
}

function findInPath(binaryName: string): string | null {
  const envPath = process.env.PATH ?? '';
  const sep = process.platform === 'win32' ? ';' : ':';
  for (const dir of envPath.split(sep)) {
    if (!dir) continue;
    const candidate = path.join(dir, binaryName);
    if (fs.existsSync(candidate)) return candidate;
  }
  return null;
}

function findModelInDirs(dirs: string[]): string | null {
  const preferred = [
    'ggml-base.en.bin',
    'ggml-tiny.en.bin',
    'ggml-small.en.bin',
    'ggml-large-v3-turbo-q5_0.bin',
    'ggml-base.bin',
    'ggml-tiny.bin',
    'ggml-small.bin'
  ];

  for (const dir of dirs) {
    if (!dir || !fs.existsSync(dir)) continue;
    for (const name of preferred) {
      const full = path.join(dir, name);
      if (fs.existsSync(full)) return full;
    }
    try {
      const anyBin = fs.readdirSync(dir).find((f) => f.toLowerCase().endsWith('.bin'));
      if (anyBin) return path.join(dir, anyBin);
    } catch {
      // ignore
    }
  }
  return null;
}

function parseHostPort(serverUrl: string): { host: string; port: number; origin: string } {
  try {
    const u = new URL(serverUrl);
    const port = u.port ? Number(u.port) : u.protocol === 'https:' ? 443 : 80;
    return { host: u.hostname || '127.0.0.1', port, origin: `${u.protocol}//${u.host}` };
  } catch {
    return { host: '127.0.0.1', port: 8178, origin: 'http://127.0.0.1:8178' };
  }
}

async function downloadToBuffer(
  url: string,
  onProgress: (ratio: number) => void
): Promise<Buffer> {
  const res = await fetch(url, {
    headers: { 'User-Agent': 'Astra-Live/0.1.0' }
  });
  if (!res.ok) {
    throw new Error(`Download failed (HTTP ${res.status})`);
  }
  const total = Number(res.headers.get('content-length') ?? 0);
  if (!res.body) {
    const buf = Buffer.from(await res.arrayBuffer());
    onProgress(1);
    return buf;
  }

  const reader = res.body.getReader();
  const chunks: Uint8Array[] = [];
  let received = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    if (value) {
      chunks.push(value);
      received += value.byteLength;
      if (total > 0) {
        onProgress(Math.min(1, received / total));
      }
    }
  }
  onProgress(1);
  return Buffer.concat(chunks);
}

/**
 * Discovers, installs (with user consent), probes, and manages a local
 * `whisper-server.exe` process so users can run 100% offline local Whisper
 * directly from Astra Live without opening a terminal.
 */
export class LocalWhisperManager {
  private child: ChildProcess | null = null;
  private managedRunning = false;
  private managedModel = '';
  private lastExternalProbe = false;
  private installing = false;
  private installProgress: number | null = null;
  private installStage = '';
  private lastError = '';
  private cachedSystemDir = '';
  private cachedSystemCheck: SystemWhisperCheck | null = null;

  discover(creds: ResolvedCredentials): { binaryPath: string | null; modelPath: string | null } {
    const customDir = creds.whisperInstallDir;
    const astraWhisperDir = path.join(getDefaultAstraDir(), 'whisper');
    const localAppData = process.env.LOCALAPPDATA ?? path.join(os.homedir(), 'AppData', 'Local');
    const binName = process.platform === 'win32' ? 'whisper-server.exe' : 'whisper-server';

    const binaryPath =
      findExistingFile([
        creds.whisperBinaryPath,
        path.join(customDir, binName),
        path.join(astraWhisperDir, binName),
        path.join(localAppData, 'whisper', binName),
        path.join('C:\\whisper', binName)
      ]) ?? findInPath(binName);

    const modelDirs = [
      path.join(customDir, 'models'),
      customDir,
      path.join(astraWhisperDir, 'models'),
      astraWhisperDir,
      binaryPath ? path.join(path.dirname(binaryPath), 'models') : '',
      binaryPath ? path.dirname(binaryPath) : '',
      path.join(localAppData, 'whisper', 'models')
    ];

    const modelPath =
      findExistingFile([creds.whisperModelPath]) ?? findModelInDirs(modelDirs);

    return { binaryPath, modelPath };
  }

  async probe(serverUrl: string): Promise<boolean> {
    const { origin } = parseHostPort(serverUrl);
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 900);
    try {
      const res = await fetch(origin, { method: 'GET', signal: controller.signal });
      this.lastExternalProbe = res.status > 0;
      return this.lastExternalProbe;
    } catch {
      this.lastExternalProbe = false;
      return false;
    } finally {
      clearTimeout(timer);
    }
  }

  getStatus(creds: ResolvedCredentials): LocalWhisperStatus {
    const { binaryPath, modelPath } = this.discover(creds);
    const installed = Boolean(binaryPath && modelPath);
    const running = this.managedRunning || this.lastExternalProbe;

    let detail = 'Ready';
    if (this.installing) {
      detail = this.installStage || 'Downloading Local Whisper…';
    } else if (running) {
      detail = this.managedRunning ? 'Local Whisper running ✓' : 'External server detected ✓';
    } else if (this.lastError) {
      detail = this.lastError;
    } else if (!installed) {
      detail = 'Not installed — download once to run 100% offline';
    } else {
      detail = `Installed (${path.basename(modelPath!)}) — auto-starts on Mic`;
    }

    if (!this.cachedSystemCheck || this.cachedSystemDir !== creds.whisperInstallDir) {
      this.cachedSystemDir = creds.whisperInstallDir;
      this.cachedSystemCheck = checkSystemForWhisper(creds.whisperInstallDir);
    }

    return {
      running,
      installed,
      installing: this.installing,
      installProgress: this.installProgress,
      installStage: this.installStage,
      binaryPath,
      modelPath,
      installDir: creds.whisperInstallDir,
      url: creds.whisperServerUrl,
      wsUrl: creds.whisperWsUrl,
      detail,
      systemCheck: this.cachedSystemCheck
    };
  }

  /**
   * Downloads the official whisper.cpp Windows x64 binary (`whisper-server.exe` + DLLs)
   * and the chosen GGML model into `creds.whisperInstallDir` (user-selectable drive/folder),
   * then starts the server.
   */
  async install(
    modelId: WhisperModelId,
    creds: ResolvedCredentials,
    onProgress: () => void
  ): Promise<LocalWhisperStatus> {
    if (this.installing) return this.getStatus(creds);
    this.installing = true;
    this.lastError = '';
    this.installProgress = 2;
    this.installStage = 'Checking latest whisper.cpp release…';
    onProgress();

    const whisperDir = creds.whisperInstallDir || path.join(getDefaultAstraDir(), 'whisper');
    const modelsDir = path.join(whisperDir, 'models');
    fs.mkdirSync(modelsDir, { recursive: true });

    try {
      const { binaryPath } = this.discover(creds);
      if (!binaryPath) {
        if (process.platform !== 'win32') {
          throw new Error('Auto-installer currently supports Windows x64. Install whisper-server on PATH.');
        }

        const relRes = await fetch(
          'https://api.github.com/repos/ggml-org/whisper.cpp/releases?per_page=10',
          { headers: { 'User-Agent': 'Astra-Live/0.1.0', Accept: 'application/vnd.github+json' } }
        );
        if (!relRes.ok) {
          throw new Error(`Could not query whisper.cpp releases (HTTP ${relRes.status})`);
        }
        const releases = (await relRes.json()) as Array<{
          assets?: Array<{ name?: string; browser_download_url?: string }>;
        }>;
        const allAssets = releases.flatMap((r) => r.assets ?? []);
        const asset =
          allAssets.find(
            (a) =>
              typeof a.name === 'string' &&
              /^whisper-bin-x64\.zip$/i.test(a.name) &&
              typeof a.browser_download_url === 'string'
          ) ??
          allAssets.find(
            (a) =>
              typeof a.name === 'string' &&
              /whisper.*bin.*x64\.zip$/i.test(a.name) &&
              !/cuda|opencl/i.test(a.name) &&
              typeof a.browser_download_url === 'string'
          );
        if (!asset?.browser_download_url) {
          throw new Error('Could not find whisper-bin-x64.zip in recent whisper.cpp releases');
        }

        this.installStage = 'Downloading whisper-server.exe…';
        onProgress();
        const zipBuf = await downloadToBuffer(asset.browser_download_url, (ratio) => {
          this.installProgress = Math.round(5 + ratio * 25);
          onProgress();
        });

        this.installStage = 'Extracting whisper-server.exe…';
        this.installProgress = 32;
        onProgress();
        const extracted = extractWhisperBinariesFromZip(zipBuf, whisperDir);
        if (!extracted.some((f) => f.toLowerCase().endsWith('whisper-server.exe'))) {
          throw new Error('whisper-server.exe was not found inside release ZIP');
        }
      }

      const spec = WHISPER_MODEL_CATALOG[modelId] ?? WHISPER_MODEL_CATALOG['base.en'];
      const modelDest = path.join(modelsDir, spec.fileName);
      if (!fs.existsSync(modelDest)) {
        this.installStage = `Downloading ${spec.fileName} (${spec.sizeMb} MB)…`;
        this.installProgress = 35;
        onProgress();

        const modelBuf = await downloadToBuffer(spec.url, (ratio) => {
          const pct = Math.round(35 + ratio * 60);
          if (pct !== this.installProgress) {
            this.installProgress = pct;
            onProgress();
          }
        });
        fs.writeFileSync(modelDest, modelBuf);
      }

      // Stop any running server so it restarts cleanly with the newly selected model
      this.stop();
      creds = { ...creds, whisperModelPath: modelDest };

      this.installStage = 'Starting local Whisper server…';
      this.installProgress = 97;
      onProgress();
    } catch (err) {
      this.lastError = err instanceof Error ? err.message : String(err);
      this.installing = false;
      this.installProgress = null;
      this.installStage = '';
      onProgress();
      return this.getStatus(creds);
    }

    this.installing = false;
    this.installProgress = null;
    this.installStage = '';
    onProgress();
    return this.start(creds);
  }

  async start(creds: ResolvedCredentials): Promise<LocalWhisperStatus> {
    this.lastError = '';
    if (await this.probe(creds.whisperServerUrl)) {
      return this.getStatus(creds);
    }

    const { binaryPath, modelPath } = this.discover(creds);
    if (!binaryPath || !modelPath) {
      this.lastError = !binaryPath
        ? 'whisper-server.exe not installed yet'
        : 'GGML model not installed yet';
      return this.getStatus(creds);
    }

    const { host, port } = parseHostPort(creds.whisperServerUrl);
    const threads = String(Math.min(8, Math.max(4, os.cpus()?.length || 4)));
    try {
      const proc = spawn(
        binaryPath,
        ['--host', host, '--port', String(port), '-t', threads, '-m', modelPath],
        {
          cwd: path.dirname(binaryPath),
          windowsHide: true,
          stdio: ['ignore', 'ignore', 'pipe']
        }
      );

      this.child = proc;
      this.managedRunning = true;
      this.managedModel = path.basename(modelPath);

      let errTail = '';
      proc.stderr?.on('data', (chunk: Buffer) => {
        errTail = (errTail + chunk.toString('utf8')).slice(-200);
      });

      proc.once('error', (err) => {
        this.managedRunning = false;
        this.child = null;
        this.lastError = err.message;
      });

      proc.once('exit', (code) => {
        this.managedRunning = false;
        this.child = null;
        if (code && code !== 0 && !this.lastError) {
          this.lastError = errTail.trim() || `whisper-server exited (${code})`;
        }
      });

      for (let i = 0; i < 20; i++) {
        if (!this.managedRunning) break;
        if (await this.probe(creds.whisperServerUrl)) {
          return this.getStatus(creds);
        }
        await new Promise((r) => setTimeout(r, 250));
      }
    } catch (err) {
      this.managedRunning = false;
      this.lastError = err instanceof Error ? err.message : String(err);
    }

    return this.getStatus(creds);
  }

  /** Model of the server Astra Live started; empty for a server it did not start. */
  runningModel(): string {
    return this.managedRunning ? this.managedModel : '';
  }

  stop(): void {
    if (this.child) {
      try {
        this.child.kill();
      } catch {
        // ignore
      }
      this.child = null;
    }
    this.managedRunning = false;
    this.lastExternalProbe = false;
  }
}
