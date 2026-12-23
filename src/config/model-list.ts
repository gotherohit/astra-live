import * as fs from 'node:fs';
import * as path from 'node:path';
import shipped from './models.json';

/**
 * Which models Astra Live uses, best first. The list is `models.json` next to this file.
 * Running apps read the newest version from GitHub once a day, so replacing a retired
 * model needs no release. If every listed one is gone, the provider's own list is searched.
 */
const LIST_URL = 'https://raw.githubusercontent.com/gotherohit/astra-live/main/src/config/models.json';
const DAY = 24 * 60 * 60 * 1000;
const FORMAT = 1;
export const MODEL_ID = /^[a-z0-9][\w.:/-]{1,79}$/i;

export type ModelRole = keyof typeof shipped.models;
type Models = Partial<Record<ModelRole, string[]>>;

/** Names in a provider's list that fit a role, for when all known ones are gone. */
const SEARCH: Partial<Record<ModelRole, { provider: 'gemini' | 'openai' | 'groq'; fits: RegExp; not: RegExp }>> = {
  // "duplex" speaks another protocol, and "thinking" needs settings of its own and is slow.
  'gemini-live': { provider: 'gemini', fits: /^gemini-.*\blive\b/, not: /translate|transcribe|robotics|duplex|thinking/ },
  'openai-realtime': { provider: 'openai', fits: /^gpt-realtime/, not: /translate|whisper/ },
  'openai-realtime-transcribe': { provider: 'openai', fits: /^gpt-.*transcribe/, not: /diarize|live/ },
  'openai-stt': { provider: 'openai', fits: /^gpt-.*transcribe/, not: /diarize|live/ },
  'groq-stt': { provider: 'groq', fits: /^whisper/, not: /-en$/ },
  // Not the "pro" ones: they cost several times as much as what the user was told.
  'gemini-image': { provider: 'gemini', fits: /^gemini-.*(?:flash-image|nano-banana)/, not: /pro|preview/ },
  'openai-image': { provider: 'openai', fits: /^gpt-image-.*(?:flare|mini)/, not: /pro/ }
};

/** True when a provider says that a model does not exist (any more), not that it is busy or refused. */
export function isModelGone(error: unknown): boolean {
  const text = error instanceof Error ? error.message : String(error);
  if (/unsupported_(?:parameter|value)|HTTP (?:401|429|5\d\d)|quota|rate.?limit/i.test(text)) return false;
  return (
    /model_not_found|invalid_model\b|not_found_error.{0,60}\bmodel/i.test(text) ||
    /\bmodels?\b.{0,140}?(?:not found|does(?: not|n't) exist|is not supported (?:in|when|for)|is not available|no longer (?:available|supported|exists)|(?:has been|was|is|been) (?:retired|deprecated|decommissioned|discontinued|shut ?down|removed))/i.test(text)
  );
}

function readList(raw: unknown): Models | null {
  const list = raw as { format?: unknown; models?: Record<string, unknown> } | null;
  // A newer format is for newer versions of the app.
  if (list?.format !== FORMAT || typeof list.models !== 'object' || !list.models) return null;
  const models: Models = {};
  for (const role of Object.keys(shipped.models) as ModelRole[]) {
    const names = list.models[role];
    if (!Array.isArray(names)) continue;
    const valid = names.filter((n): n is string => typeof n === 'string' && MODEL_ID.test(n)).slice(0, 10);
    if (valid.length > 0) models[role] = valid;
  }
  return Object.keys(models).length > 0 ? models : null;
}

export class ModelList {
  private current: Models = {};
  private readAt = 0;
  private file: string | null = null;
  private timer: NodeJS.Timeout | null = null;
  private readonly gone = new Map<string, number>();
  /** Told once per model, so the user knows why another one answers. */
  onSwitch: (from: string, to: string) => void = () => {};

  constructor(private readonly get: typeof fetch = (...args) => fetch(...args)) {}

  /** Uses the last list read from GitHub, and looks for a newer one now and then daily. */
  start(folder: string): Promise<void> {
    this.file = path.join(folder, 'live-models.json');
    try {
      const saved = JSON.parse(fs.readFileSync(this.file, 'utf8')) as { readAt?: number; list?: unknown };
      const models = readList(saved.list);
      if (models) {
        this.current = models;
        this.readAt = Number(saved.readAt) || 0;
      }
    } catch {
      // First start: the shipped list is used.
    }
    this.timer ??= setInterval(() => void this.refresh(), DAY / 12);
    this.timer.unref?.();
    return this.refresh();
  }

  stop(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }

  async refresh(): Promise<void> {
    const age = Date.now() - this.readAt;
    if (age >= 0 && age < DAY) return;
    try {
      const res = await this.get(LIST_URL, { signal: AbortSignal.timeout(8000), headers: { 'User-Agent': 'Astra-Live' } });
      if (!res.ok) return;
      const list: unknown = JSON.parse((await res.text()).slice(0, 50_000));
      const models = readList(list);
      if (!models) return;
      this.current = models;
      this.readAt = Date.now();
      if (this.file) fs.writeFileSync(this.file, JSON.stringify({ readAt: this.readAt, list }));
    } catch {
      // Offline: keep the list we have.
    }
  }

  isGone(model: string): boolean {
    const until = this.gone.get(model) ?? 0;
    return until > Date.now();
  }

  markGone(model: string): void {
    this.gone.set(model, Date.now() + DAY);
  }

  /** The user tried it again, and it works. */
  unmarkGone(model: string): void {
    this.gone.delete(model);
  }

  /** Best first. A model the user chose comes before all others. */
  names(role: ModelRole, chosen?: string): string[] {
    const all = [chosen, ...(this.current[role] ?? []), ...shipped.models[role]].filter((m): m is string => Boolean(m));
    return [...new Set(all)].filter((m) => !this.isGone(m));
  }

  /** Runs with the best model, and with the next one whenever a model turns out to be gone. */
  async use<T>(
    role: ModelRole,
    apiKey: string,
    run: (model: string) => Promise<T>,
    chosen?: string
  ): Promise<T> {
    let failed: { model: string; error: unknown } | null = null;
    let searched = false;
    let queue = this.names(role, chosen);
    for (;;) {
      if (queue.length === 0 && !searched) {
        searched = true;
        queue = (await this.available(role, apiKey)).models.filter((m) => !this.isGone(m)).slice(0, 4);
      }
      const model = queue.shift();
      if (!model) throw failed?.error ?? new Error(`No model is available for ${role}.`);
      try {
        const result = await run(model);
        if (failed) this.switched(failed.model, model);
        return result;
      } catch (error) {
        if (!isModelGone(error)) throw error;
        this.markGone(model);
        failed ??= { model, error };
      }
    }
  }

  switched(from: string, to: string): void {
    console.log(`[Models] ${from} is not available any more; using ${to}`);
    this.onSwitch(from, to);
  }

  /** The models in the provider's list that fit a role, newest first. */
  async available(role: ModelRole, apiKey: string): Promise<{ models: string[]; error?: string }> {
    const how = SEARCH[role];
    if (!how || !apiKey) return { models: [] };
    try {
      const [url, headers] =
        how.provider === 'gemini'
          ? ['https://generativelanguage.googleapis.com/v1beta/models?pageSize=1000', { 'x-goog-api-key': apiKey }]
          : [
              how.provider === 'groq' ? 'https://api.groq.com/openai/v1/models' : 'https://api.openai.com/v1/models',
              { Authorization: `Bearer ${apiKey}` }
            ];
      const res = await this.get(url as string, { headers: headers as Record<string, string>, signal: AbortSignal.timeout(8000) });
      if (!res.ok) return { models: [], error: `HTTP ${res.status}` };
      const json = (await res.json()) as { data?: Array<{ id?: string }>; models?: Array<{ name?: string }> };
      const ids = [...(json.data ?? []).map((m) => m.id ?? ''), ...(json.models ?? []).map((m) => (m.name ?? '').replace(/^models\//, ''))];
      const version = (id: string) => Number(/\d+(?:\.\d+)?/.exec(id)?.[0] ?? 0);
      const models = ids
        .filter((id) => MODEL_ID.test(id) && how.fits.test(id) && !how.not.test(id))
        .sort((a, b) => version(b) - version(a) || a.length - b.length);
      return { models };
    } catch {
      return { models: [], error: 'no connection' };
    }
  }
}

export const modelList = new ModelList();
