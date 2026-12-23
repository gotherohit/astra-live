import { app, shell } from 'electron';
import { spawn } from 'node:child_process';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import type { UpdateInfo } from '../shared/types';

const RELEASES_API = 'https://api.github.com/repos/gotherohit/astra-live/releases?per_page=5';

/**
 * Compares two semver strings (including pre-release suffixes like `0.1.0-beta.2` vs `0.1.0-beta.3`).
 * Returns > 0 if `a > b`, < 0 if `a < b`, 0 if equal.
 */
export function compareSemver(a: string, b: string): number {
  const clean = (v: string) => v.trim().replace(/^v/i, '');
  const [aCore, aPre = ''] = clean(a).split('-', 2);
  const [bCore, bPre = ''] = clean(b).split('-', 2);

  const aNums = aCore.split('.').map((n) => parseInt(n, 10) || 0);
  const bNums = bCore.split('.').map((n) => parseInt(n, 10) || 0);
  for (let i = 0; i < Math.max(aNums.length, bNums.length); i++) {
    const diff = (aNums[i] ?? 0) - (bNums[i] ?? 0);
    if (diff !== 0) return diff;
  }

  // Stable release > pre-release (e.g. 0.1.0 > 0.1.0-beta.2)
  if (!aPre && bPre) return 1;
  if (aPre && !bPre) return -1;
  if (aPre === bPre) return 0;

  const aParts = aPre.split('.');
  const bParts = bPre.split('.');
  for (let i = 0; i < Math.max(aParts.length, bParts.length); i++) {
    const ap = aParts[i] ?? '';
    const bp = bParts[i] ?? '';
    const an = Number(ap);
    const bn = Number(bp);
    if (!Number.isNaN(an) && !Number.isNaN(bn)) {
      if (an !== bn) return an - bn;
    } else if (ap !== bp) {
      return ap.localeCompare(bp);
    }
  }
  return 0;
}

/**
 * Starts the installer as an update: it then waits for Astra Live to close
 * instead of asking the user to close it.
 */
export function startInstaller(file: string): Promise<void> {
  return new Promise((resolve, reject) => {
    const child = spawn(file, ['--updated'], { detached: true, stdio: 'ignore' });
    child.once('error', reject);
    child.once('spawn', () => {
      child.unref();
      resolve();
    });
  });
}

/**
 * Lightweight GitHub Releases update checker & 1-click installer launcher.
 * Works cleanly for both unsigned Beta builds and future signed builds.
 */
export class UpdateManager {
  private info: UpdateInfo;

  constructor(currentVersion?: string) {
    this.info = {
      available: false,
      currentVersion: currentVersion ?? app.getVersion(),
      latestVersion: null,
      downloadUrl: null,
      releaseUrl: null,
      downloading: false,
      progress: null
    };
  }

  getInfo(): UpdateInfo {
    return { ...this.info };
  }

  async checkForUpdates(): Promise<UpdateInfo> {
    try {
      const res = await fetch(RELEASES_API, {
        headers: { 'User-Agent': 'Astra-Live', Accept: 'application/vnd.github+json' }
      });
      if (!res.ok) return this.getInfo();
      const releases = (await res.json()) as Array<{
        tag_name?: string;
        html_url?: string;
        draft?: boolean;
        assets?: Array<{ name?: string; browser_download_url?: string }>;
      }>;

      const candidate = releases.find(
        (r) =>
          !r.draft &&
          typeof r.tag_name === 'string' &&
          Array.isArray(r.assets) &&
          r.assets.some((a) => typeof a.name === 'string' && a.name.toLowerCase().endsWith('.exe'))
      );

      if (!candidate?.tag_name) return this.getInfo();

      const latest = candidate.tag_name.replace(/^v/i, '');
      if (compareSemver(latest, this.info.currentVersion) > 0) {
        const exeAsset = candidate.assets?.find(
          (a) => typeof a.name === 'string' && a.name.toLowerCase().endsWith('.exe')
        );
        this.info = {
          ...this.info,
          available: true,
          latestVersion: latest,
          downloadUrl: exeAsset?.browser_download_url ?? null,
          releaseUrl: candidate.html_url ?? 'https://github.com/gotherohit/astra-live/releases'
        };
      }
    } catch {
      // Offline or rate-limited — stay silent
    }
    return this.getInfo();
  }

  async downloadAndLaunch(onProgress: () => void): Promise<{ launched: boolean; error?: string }> {
    if (this.info.downloading) return { launched: false };
    if (!this.info.downloadUrl) {
      if (this.info.releaseUrl) {
        await shell.openExternal(this.info.releaseUrl);
      }
      return { launched: false };
    }

    this.info.downloading = true;
    this.info.progress = 2;
    onProgress();

    try {
      const res = await fetch(this.info.downloadUrl, {
        headers: { 'User-Agent': 'Astra-Live' }
      });
      if (!res.ok) {
        throw new Error(`HTTP ${res.status}`);
      }

      const total = Number(res.headers.get('content-length') ?? 0);
      const chunks: Uint8Array[] = [];
      let received = 0;

      if (res.body) {
        const reader = res.body.getReader();
        for (;;) {
          const { done, value } = await reader.read();
          if (done) break;
          if (value) {
            chunks.push(value);
            received += value.byteLength;
            if (total > 0) {
              const pct = Math.min(99, Math.round((received / total) * 100));
              if (pct !== this.info.progress) {
                this.info.progress = pct;
                onProgress();
              }
            }
          }
        }
      } else {
        chunks.push(new Uint8Array(await res.arrayBuffer()));
      }

      const fileName = `Astra-Live-Setup-${this.info.latestVersion ?? 'latest'}.exe`;
      const destPath = path.join(os.tmpdir(), fileName);
      fs.writeFileSync(destPath, Buffer.concat(chunks));

      this.info.progress = 100;
      this.info.downloading = false;
      onProgress();

      try {
        await startInstaller(destPath);
      } catch {
        const openErr = await shell.openPath(destPath);
        if (openErr) throw new Error(openErr);
      }
      return { launched: true };
    } catch (err) {
      this.info.downloading = false;
      this.info.progress = null;
      onProgress();
      return { launched: false, error: err instanceof Error ? err.message : String(err) };
    }
  }
}
