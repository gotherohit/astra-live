import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import type {
  AskMode,
  BrainMode,
  KeyProvider,
  KeySource,
  ProviderConfigSummary,
  RealtimeProvider
} from '../shared/types';
import { DEFAULT_SHORTCUT, shortcutProblem } from '../shared/shortcut';
import { AstraSecureKeys } from './astra-secure-keys';

export interface ResolvedCredentials {
  geminiApiKey: string | null;
  openaiApiKey: string | null;
  groqApiKey: string | null;
  anthropicApiKey: string | null;
  openRouterApiKey: string | null;
  customApiKey: string | null;
  geminiSource: KeySource;
  openaiSource: KeySource;
  groqSource: KeySource;
  anthropicSource: KeySource;
  openRouterSource: KeySource;
  customSource: KeySource;
  preferredProvider: RealtimeProvider;
  preferredBrain: BrainMode;
  geminiModel: string;
  geminiVisionModel: string;
  openaiModel: string;
  openaiBrainModel: string;
  claudeBrainModel: string;
  openRouterModel: string;
  codexBrainModel: string;
  customBaseUrl: string;
  customModel: string;
  whisperServerUrl: string;
  whisperWsUrl: string;
  whisperInstallDir: string;
  whisperBinaryPath: string | null;
  whisperModelPath: string | null;
  onboardingCompleted: boolean;
  visibleInRecordings: boolean;
  /** A quick model starts each ChatGPT task; the chosen one takes over if it gets stuck. */
  fastModelFirst: boolean;
  askMode: AskMode;
  /** Switch listening off while a task runs. */
  muteWhileWorking: boolean;
  /** Check whether words were said to Astra Live at all. */
  noisyRoom: boolean;
  /** Keys that switch listening on and off. */
  shortcut: string;
}

export interface LiveConfigFile {
  preferredProvider?: RealtimeProvider;
  preferredBrain?: BrainMode;
  geminiApiKey?: string;
  openaiApiKey?: string;
  groqApiKey?: string;
  anthropicApiKey?: string;
  openRouterApiKey?: string;
  customApiKey?: string;
  geminiModel?: string;
  geminiVisionModel?: string;
  openaiModel?: string;
  openaiBrainModel?: string;
  claudeBrainModel?: string;
  openRouterModel?: string;
  codexBrainModel?: string;
  customBaseUrl?: string;
  customModel?: string;
  whisperServerUrl?: string;
  whisperWsUrl?: string;
  whisperInstallDir?: string;
  whisperBinaryPath?: string;
  whisperModelPath?: string;
  onboardingCompleted?: boolean;
  visibleInRecordings?: boolean;
  fastModelFirst?: boolean;
  askMode?: AskMode;
  muteWhileWorking?: boolean;
  noisyRoom?: boolean;
  shortcut?: string;
}

/** Anything unexpected in the file means the middle way, never the loosest. */
function toAskMode(value: unknown): AskMode {
  return value === 'careful' || value === 'handsfree' ? value : 'balanced';
}

/** The first one in models.json that exists. */
export const DEFAULT_GEMINI_LIVE_MODEL = 'auto';
export const DEFAULT_GEMINI_VISION_MODEL = 'auto';
export const DEFAULT_OPENAI_REALTIME_MODEL = 'auto';
export const DEFAULT_OPENAI_BRAIN_MODEL = 'auto';
export const DEFAULT_CLAUDE_BRAIN_MODEL = 'auto';
export const DEFAULT_OPENROUTER_MODEL = 'auto';
export const DEFAULT_CUSTOM_BASE_URL = 'http://127.0.0.1:11434/v1';
export const DEFAULT_CUSTOM_MODEL = 'auto';
export const DEFAULT_WHISPER_SERVER_URL = 'http://127.0.0.1:8178/inference';
export const DEFAULT_WHISPER_WS_URL = 'ws://127.0.0.1:8179/ws';

function readJsonSafe(filePath: string): Record<string, unknown> | null {
  try {
    if (!fs.existsSync(filePath)) return null;
    const raw = fs.readFileSync(filePath, 'utf8');
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : null;
  } catch {
    return null;
  }
}

function asNonEmptyString(val: unknown): string | null {
  if (typeof val !== 'string') return null;
  const trimmed = val.trim();
  return trimmed.length > 0 ? trimmed : null;
}

function getNested(obj: Record<string, unknown> | null, keyPath: string[]): string | null {
  let curr: unknown = obj;
  for (const key of keyPath) {
    if (!curr || typeof curr !== 'object' || Array.isArray(curr)) return null;
    curr = (curr as Record<string, unknown>)[key];
  }
  return asNonEmptyString(curr);
}

const KEY_CANDIDATE_PATHS: Record<KeyProvider, string[][]> = {
  gemini: [
    ['geminiApiKey'],
    ['googleApiKey'],
    ['GEMINI_API_KEY'],
    ['GOOGLE_API_KEY'],
    ['gemini'],
    ['google'],
    ['gemini', 'apiKey'],
    ['gemini', 'key'],
    ['google', 'apiKey'],
    ['google', 'key'],
    ['providers', 'gemini', 'apiKey'],
    ['providers', 'gemini', 'key'],
    ['providers', 'google', 'apiKey'],
    ['providers', 'google', 'key'],
    ['keys', 'gemini'],
    ['keys', 'google'],
    ['apiKeys', 'gemini'],
    ['apiKeys', 'google']
  ],
  openai: [
    ['openaiApiKey'],
    ['OPENAI_API_KEY'],
    ['openai'],
    ['openai', 'apiKey'],
    ['openai', 'key'],
    ['providers', 'openai', 'apiKey'],
    ['providers', 'openai', 'key'],
    ['keys', 'openai'],
    ['apiKeys', 'openai']
  ],
  groq: [
    ['groqApiKey'],
    ['GROQ_API_KEY'],
    ['groq'],
    ['groq', 'apiKey'],
    ['groq', 'key'],
    ['providers', 'groq', 'apiKey'],
    ['providers', 'groq', 'key'],
    ['keys', 'groq'],
    ['apiKeys', 'groq']
  ],
  anthropic: [
    ['anthropicApiKey'],
    ['claudeApiKey'],
    ['ANTHROPIC_API_KEY'],
    ['anthropic'],
    ['claude'],
    ['anthropic', 'apiKey'],
    ['anthropic', 'key'],
    ['claude', 'apiKey'],
    ['providers', 'anthropic', 'apiKey'],
    ['providers', 'claude', 'apiKey'],
    ['keys', 'anthropic'],
    ['apiKeys', 'anthropic']
  ],
  openrouter: [
    ['openRouterApiKey'],
    ['openrouterApiKey'],
    ['OPENROUTER_API_KEY'],
    ['openrouter'],
    ['openrouter', 'apiKey'],
    ['openrouter', 'key'],
    ['providers', 'openrouter', 'apiKey'],
    ['keys', 'openrouter'],
    ['apiKeys', 'openrouter']
  ],
  custom: [
    ['customApiKey'],
    ['ASTRA_LIVE_CUSTOM_API_KEY'],
    ['custom', 'apiKey'],
    ['keys', 'custom']
  ]
};

function extractKeyFromObject(
  obj: Record<string, unknown> | null,
  provider: KeyProvider
): string | null {
  if (!obj) return null;
  for (const p of KEY_CANDIDATE_PATHS[provider]) {
    const found = getNested(obj, p);
    if (found) return found;
  }
  return null;
}

function resolveKey(
  provider: KeyProvider,
  envNames: string[],
  env: NodeJS.ProcessEnv,
  liveCfg: Record<string, unknown> | null,
  astraCred: Record<string, unknown> | null,
  astraCfg: Record<string, unknown> | null,
  secure: AstraSecureKeys
): { key: string | null; source: KeySource } {
  for (const name of envNames) {
    const val = asNonEmptyString(env[name]);
    if (val) return { key: val, source: 'env' };
  }
  const fromLive = extractKeyFromObject(liveCfg, provider);
  if (fromLive) return { key: fromLive, source: 'live-config' };
  if (secure.isSecured(provider)) {
    // Never the plain file: what is left there is old.
    const key = secure.read(provider);
    return { key, source: key ? 'astra-secure' : 'none' };
  }
  const fromCred = extractKeyFromObject(astraCred, provider);
  if (fromCred) return { key: fromCred, source: 'astra-cred' };
  const fromCfg = extractKeyFromObject(astraCfg, provider);
  if (fromCfg) return { key: fromCfg, source: 'astra-config' };
  return { key: null, source: 'none' };
}

export function getDefaultAstraDir(): string {
  return path.join(os.homedir(), '.astra');
}

const VALID_PROVIDERS: RealtimeProvider[] = [
  'gemini',
  'openai',
  'whisper-local',
  'whisper-ws',
  'groq-stt',
  'openai-stt'
];

const VALID_BRAINS: BrainMode[] = [
  'chatgpt-sub',
  'openai-api',
  'claude-api',
  'openrouter-api',
  'gemini-vision',
  'custom-api',
  'antigravity',
  'direct'
];

/**
 * Resolves API keys & endpoints for all Voice Ears and Action Brains.
 * Reads ~/.astra/config.json and the keys of Astra (astra-cred.json, or secure-keys.json) read-only,
 * plus ~/.astra/live-config.json and environment variables.
 */
export function loadAstraCredentials(options?: {
  astraDir?: string;
  env?: NodeJS.ProcessEnv;
}): ResolvedCredentials {
  const astraDir = options?.astraDir ?? getDefaultAstraDir();
  const env = options?.env ?? process.env;

  const liveCfg = readJsonSafe(path.join(astraDir, 'live-config.json'));
  const astraCred = readJsonSafe(path.join(astraDir, 'astra-cred.json'));
  const astraCfg = readJsonSafe(path.join(astraDir, 'config.json'));

  const secure = new AstraSecureKeys(astraDir, astraCfg);

  const gemini = resolveKey('gemini', ['GEMINI_API_KEY', 'GOOGLE_API_KEY'], env, liveCfg, astraCred, astraCfg, secure);
  const openai = resolveKey('openai', ['OPENAI_API_KEY'], env, liveCfg, astraCred, astraCfg, secure);
  const groq = resolveKey('groq', ['GROQ_API_KEY'], env, liveCfg, astraCred, astraCfg, secure);
  const anthropic = resolveKey('anthropic', ['ANTHROPIC_API_KEY'], env, liveCfg, astraCred, astraCfg, secure);
  const openRouter = resolveKey('openrouter', ['OPENROUTER_API_KEY'], env, liveCfg, astraCred, astraCfg, secure);
  const custom = resolveKey('custom', ['ASTRA_LIVE_CUSTOM_API_KEY'], env, liveCfg, astraCred, astraCfg, secure);

  const savedPref = asNonEmptyString(liveCfg?.preferredProvider) as RealtimeProvider | null;
  let preferredProvider: RealtimeProvider =
    savedPref && VALID_PROVIDERS.includes(savedPref)
      ? savedPref
      : gemini.key
        ? 'gemini'
        : groq.key
          ? 'groq-stt'
          : openai.key
            ? 'openai'
            : 'gemini';

  if (preferredProvider === 'gemini' && !gemini.key && openai.key) {
    preferredProvider = 'openai';
  } else if (preferredProvider === 'openai' && !openai.key && gemini.key) {
    preferredProvider = 'gemini';
  }

  const savedBrain = asNonEmptyString(liveCfg?.preferredBrain) as BrainMode | null;
  const preferredBrain: BrainMode =
    savedBrain && VALID_BRAINS.includes(savedBrain) ? savedBrain : 'gemini-vision';

  const savedShortcut = asNonEmptyString(liveCfg?.shortcut);

  return {
    geminiApiKey: gemini.key,
    openaiApiKey: openai.key,
    groqApiKey: groq.key,
    anthropicApiKey: anthropic.key,
    openRouterApiKey: openRouter.key,
    customApiKey: custom.key,
    geminiSource: gemini.source,
    openaiSource: openai.source,
    groqSource: groq.source,
    anthropicSource: anthropic.source,
    openRouterSource: openRouter.source,
    customSource: custom.source,
    preferredProvider,
    preferredBrain,
    geminiModel:
      asNonEmptyString(liveCfg?.geminiModel) ??
      asNonEmptyString(env.ASTRA_LIVE_GEMINI_MODEL) ??
      DEFAULT_GEMINI_LIVE_MODEL,
    geminiVisionModel:
      asNonEmptyString(liveCfg?.geminiVisionModel) ??
      asNonEmptyString(env.ASTRA_LIVE_VISION_MODEL) ??
      DEFAULT_GEMINI_VISION_MODEL,
    openaiModel:
      asNonEmptyString(liveCfg?.openaiModel) ??
      asNonEmptyString(env.ASTRA_LIVE_OPENAI_MODEL) ??
      DEFAULT_OPENAI_REALTIME_MODEL,
    openaiBrainModel:
      asNonEmptyString(liveCfg?.openaiBrainModel) ??
      asNonEmptyString(env.ASTRA_LIVE_OPENAI_BRAIN_MODEL) ??
      DEFAULT_OPENAI_BRAIN_MODEL,
    claudeBrainModel:
      asNonEmptyString(liveCfg?.claudeBrainModel) ??
      asNonEmptyString(env.ASTRA_LIVE_CLAUDE_BRAIN_MODEL) ??
      DEFAULT_CLAUDE_BRAIN_MODEL,
    openRouterModel:
      asNonEmptyString(liveCfg?.openRouterModel) ??
      asNonEmptyString(env.ASTRA_LIVE_OPENROUTER_MODEL) ??
      DEFAULT_OPENROUTER_MODEL,
    codexBrainModel:
      asNonEmptyString(liveCfg?.codexBrainModel) ??
      asNonEmptyString(env.ASTRA_LIVE_CODEX_MODEL) ??
      'auto',
    customBaseUrl:
      asNonEmptyString(liveCfg?.customBaseUrl) ??
      asNonEmptyString(env.ASTRA_LIVE_CUSTOM_BASE_URL) ??
      DEFAULT_CUSTOM_BASE_URL,
    customModel:
      asNonEmptyString(liveCfg?.customModel) ??
      asNonEmptyString(env.ASTRA_LIVE_CUSTOM_MODEL) ??
      DEFAULT_CUSTOM_MODEL,
    whisperServerUrl:
      asNonEmptyString(liveCfg?.whisperServerUrl) ??
      asNonEmptyString(env.ASTRA_LIVE_WHISPER_URL) ??
      DEFAULT_WHISPER_SERVER_URL,
    whisperWsUrl:
      asNonEmptyString(liveCfg?.whisperWsUrl) ??
      asNonEmptyString(env.ASTRA_LIVE_WHISPER_WS_URL) ??
      DEFAULT_WHISPER_WS_URL,
    whisperInstallDir:
      asNonEmptyString(liveCfg?.whisperInstallDir) ??
      asNonEmptyString(env.ASTRA_LIVE_WHISPER_DIR) ??
      path.join(astraDir, 'whisper'),
    whisperBinaryPath:
      asNonEmptyString(liveCfg?.whisperBinaryPath) ??
      asNonEmptyString(env.ASTRA_LIVE_WHISPER_BIN) ??
      null,
    whisperModelPath:
      asNonEmptyString(liveCfg?.whisperModelPath) ??
      asNonEmptyString(env.ASTRA_LIVE_WHISPER_MODEL) ??
      null,
    onboardingCompleted: liveCfg?.onboardingCompleted === true,
    visibleInRecordings: liveCfg?.visibleInRecordings === true,
    fastModelFirst: liveCfg?.fastModelFirst !== false,
    askMode: toAskMode(liveCfg?.askMode),
    muteWhileWorking: liveCfg?.muteWhileWorking === true,
    noisyRoom: liveCfg?.noisyRoom === true,
    shortcut: savedShortcut && !shortcutProblem(savedShortcut) ? savedShortcut : DEFAULT_SHORTCUT
  };
}

/**
 * Saves Astra Live preferences or a user-entered API key into ~/.astra/live-config.json
 * without ever modifying ~/.astra/config.json or ~/.astra/astra-cred.json.
 */
export function saveLiveConfig(
  patch: Partial<LiveConfigFile>,
  astraDir = getDefaultAstraDir()
): void {
  fs.mkdirSync(astraDir, { recursive: true });
  const filePath = path.join(astraDir, 'live-config.json');
  const existing = (readJsonSafe(filePath) ?? {}) as LiveConfigFile;
  const merged: LiveConfigFile = { ...existing, ...patch };
  fs.writeFileSync(filePath, JSON.stringify(merged, null, 2), 'utf8');
}

export function summarizeCredentials(creds: ResolvedCredentials): ProviderConfigSummary {
  return {
    activeProvider: creds.preferredProvider,
    hasGeminiKey: Boolean(creds.geminiApiKey),
    hasOpenaiKey: Boolean(creds.openaiApiKey),
    hasGroqKey: Boolean(creds.groqApiKey),
    hasAnthropicKey: Boolean(creds.anthropicApiKey),
    hasOpenRouterKey: Boolean(creds.openRouterApiKey),
    hasCustomKey: Boolean(creds.customApiKey),
    geminiSource: creds.geminiSource,
    openaiSource: creds.openaiSource,
    groqSource: creds.groqSource,
    anthropicSource: creds.anthropicSource,
    openRouterSource: creds.openRouterSource,
    customSource: creds.customSource,
    openaiBrainModel: creds.openaiBrainModel,
    claudeBrainModel: creds.claudeBrainModel,
    openRouterModel: creds.openRouterModel,
    geminiVisionModel: creds.geminiVisionModel,
    codexBrainModel: creds.codexBrainModel,
    geminiLiveModel: creds.geminiModel,
    openaiLiveModel: creds.openaiModel,
    customBaseUrl: creds.customBaseUrl,
    customModel: creds.customModel,
    whisperServerUrl: creds.whisperServerUrl,
    whisperWsUrl: creds.whisperWsUrl
  };
}
