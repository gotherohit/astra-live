export type OrbState =
  | 'idle'
  | 'listening'
  | 'thinking'
  | 'acting'
  | 'waiting_approval'
  | 'completed'
  | 'paused';

export type ActivityStepStatus = 'pending' | 'active' | 'done' | 'error';

export interface ActivityStep {
  id: string;
  label: string;
  status: ActivityStepStatus;
  timestamp: number;
}

export type RealtimeProvider =
  | 'gemini'
  | 'openai'
  | 'whisper-local'
  | 'whisper-ws'
  | 'groq-stt'
  | 'openai-stt';

export type BrainMode =
  | 'chatgpt-sub'
  | 'openai-api'
  | 'claude-api'
  | 'openrouter-api'
  | 'gemini-vision'
  | 'custom-api'
  | 'antigravity'
  | 'direct';

export type KeyProvider = 'gemini' | 'openai' | 'groq' | 'anthropic' | 'openrouter' | 'custom';

export type KeySource = 'env' | 'live-config' | 'astra-cred' | 'astra-secure' | 'astra-config' | 'none';

export type ChatGPTAuthState = 'signed_in' | 'signed_out' | 'missing' | 'signing_in';

export type WhisperModelId = 'tiny.en' | 'base.en' | 'small.en' | 'large-v3-turbo-q5_0';

export interface SystemWhisperCheck {
  totalRamGb: number;
  cpuCores: number;
  freeDiskGb: number | null;
  arch: string;
  recommendedModel: WhisperModelId;
  compatible: boolean;
  summary: string;
}

export interface LocalWhisperStatus {
  running: boolean;
  installed: boolean;
  installing: boolean;
  installProgress: number | null;
  installStage: string;
  binaryPath: string | null;
  modelPath: string | null;
  installDir: string;
  url: string;
  wsUrl: string;
  detail: string;
  systemCheck: SystemWhisperCheck;
}

export interface ProviderConfigSummary {
  activeProvider: RealtimeProvider;
  hasGeminiKey: boolean;
  hasOpenaiKey: boolean;
  hasGroqKey: boolean;
  hasAnthropicKey: boolean;
  hasOpenRouterKey: boolean;
  hasCustomKey: boolean;
  geminiSource: KeySource;
  openaiSource: KeySource;
  groqSource: KeySource;
  anthropicSource: KeySource;
  openRouterSource: KeySource;
  customSource: KeySource;
  openaiBrainModel: string;
  claudeBrainModel: string;
  openRouterModel: string;
  geminiVisionModel: string;
  codexBrainModel: string;
  /** 'auto' or the live model that the user chose. */
  geminiLiveModel: string;
  openaiLiveModel: string;
  customBaseUrl: string;
  customModel: string;
  whisperServerUrl: string;
  whisperWsUrl: string;
}

/** How often Astra Live asks before it acts. */
export type AskMode = 'careful' | 'balanced' | 'handsfree';

export interface AppSettings {
  askMode: AskMode;
  /** Switch listening off while a task runs. */
  muteWhileWorking: boolean;
  /** Check whether words were said to Astra Live, or by a TV or other people. */
  noisyRoom: boolean;
  /** Silent by default: Astra Live only speaks when explicitly enabled. */
  voiceRepliesEnabled: boolean;
  /** Whether the 1 fps screen capture stream is currently active. */
  screenStreamEnabled: boolean;
  /** Whether human takeover detection pauses automation on mouse/Esc. */
  takeoverGuardEnabled: boolean;
  /** Whether screen recordings and screenshots show the capsule and overlay. */
  visibleInRecordings: boolean;
  /** A quick model starts each ChatGPT task; the chosen one takes over if it gets stuck. */
  fastModelFirst: boolean;
  /** Active Realtime Voice Ear provider. */
  provider: RealtimeProvider;
  /** Action Brain that plans & executes desktop steps from screenshots + UIA. */
  brainMode: BrainMode;
}

export interface UpdateInfo {
  available: boolean;
  currentVersion: string;
  latestVersion: string | null;
  downloadUrl: string | null;
  releaseUrl: string | null;
  downloading: boolean;
  progress: number | null;
}

export interface LiveStatus {
  state: OrbState;
  statusText: string;
  subStatusText: string;
  currentTask: string;
  progress: number | null;
  activitySteps: ActivityStep[];
  isSpeaking: boolean;
  sessionConnected: boolean;
  chatgptAuth: ChatGPTAuthState;
  localWhisper: LocalWhisperStatus;
  updateInfo: UpdateInfo;
  providerConfig: ProviderConfigSummary;
  settings: AppSettings;
  captureStats: CaptureStats;
  /** Connected, but nothing from the microphone is used. */
  micMuted: boolean;
  /** Keys that switch listening on and off; null when other programs have taken them all. */
  shortcut: string | null;
}

export interface AudioChunkPayload {
  /** Base64-encoded 16-bit signed little-endian mono PCM. */
  pcm16Base64: string;
  sampleRate: number;
}

export interface SetupKeyRequest {
  provider: KeyProvider;
  apiKey: string;
}

export interface EndpointConfigUpdate {
  openaiBrainModel?: string;
  claudeBrainModel?: string;
  openRouterModel?: string;
  geminiVisionModel?: string;
  codexBrainModel?: string;
  customBaseUrl?: string;
  customModel?: string;
  whisperServerUrl?: string;
  whisperWsUrl?: string;
  whisperInstallDir?: string;
}

export interface CaptureStats {
  active: boolean;
  framesCaptured: number;
  framesSkipped: number;
  lastFrameAt: number | null;
  lastDiffScore: number;
  displayWidth: number;
  displayHeight: number;
  scaleFactor: number;
}

/** Normalized 0..1000 coordinate on the primary display. */
export interface NormalizedPoint {
  x: number;
  y: number;
}

/** Normalized 0..1000 bounding box on the primary display. */
export interface NormalizedRect {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface DisplayMetrics {
  /** Logical display origin X in Electron DIPs. */
  boundsX: number;
  /** Logical display origin Y in Electron DIPs. */
  boundsY: number;
  /** Logical display width in Electron DIPs. */
  width: number;
  /** Logical display height in Electron DIPs. */
  height: number;
  /** DPI scale factor (e.g. 1, 1.25, 1.5, 2). */
  scaleFactor: number;
}

export interface ScreenFrame {
  jpegBase64: string;
  jpegBytes: number;
  width: number;
  height: number;
  timestamp: number;
  diffScore: number;
  display: DisplayMetrics;
}

export interface HighlightBoxCommand {
  id: string;
  rect: NormalizedRect;
  label?: string;
  color?: string;
  ttlMs?: number;
}

export interface ClickRippleCommand {
  id: string;
  point: NormalizedPoint;
  label?: string;
  color?: string;
  ttlMs?: number;
}

export interface AiCursorCommand {
  visible: boolean;
  point?: NormalizedPoint;
  label?: string;
  state?: 'moving' | 'clicking' | 'typing';
}

export interface ScreenAnnotationCommand {
  id: string;
  kind: 'circle' | 'callout';
  point: NormalizedPoint;
  radiusPx?: number;
  text?: string;
  color?: string;
  ttlMs?: number;
}

export type WhiteboardAction = 'arrow' | 'circle' | 'box' | 'note' | 'diagram' | 'clear';

export interface WhiteboardDrawCommand {
  id: string;
  action: WhiteboardAction;
  x?: number;
  y?: number;
  toX?: number;
  toY?: number;
  width?: number;
  height?: number;
  title?: string;
  text?: string;
  /** Diagram boxes: "Name" or "Name | detail". */
  nodes?: string[];
  /** Diagram arrows: "A -> B: label". */
  edges?: string[];
  /** The control that is meant, exactly where it is. */
  rect?: NormalizedRect;
  color?: string;
}

export interface ApprovalRequest {
  id: string;
  title: string;
  description: string;
  actionSummary: string;
  /** Offer one yes for all actions of this kind until the task ends. */
  canAllowForTask?: boolean;
  targetPoint?: NormalizedPoint;
  targetRect?: NormalizedRect;
}

export interface ApprovalResponse {
  id: string;
  approved: boolean;
  forTask?: boolean;
}

export interface ClarificationPrompt {
  id: string;
  title: string;
  message: string;
  placeholder?: string;
}

export interface ClarificationResponse {
  id: string;
  text: string | null;
}

/** Shown on a card, so the user knows whether they can answer by voice. */
export interface ListeningHint {
  /** Null when no voice session is open. */
  listening: boolean | null;
  shortcut: string | null;
}

export interface OverlayCaption {
  text: string;
  tone?: 'info' | 'acting' | 'paused' | 'success' | 'warning';
  ttlMs?: number;
}

export interface SmokeTestResult {
  success: boolean;
  steps: Array<{
    name: string;
    ok: boolean;
    detail: string;
    durationMs: number;
  }>;
}

export type TranscriptRole = 'user' | 'assistant' | 'tool' | 'system';

export interface TranscriptEntry {
  timestamp: number;
  role: TranscriptRole;
  text: string;
  toolName?: string;
  ok?: boolean;
}

export interface LiveSessionTranscript {
  id: string;
  provider: RealtimeProvider;
  startedAt: number;
  endedAt: number | null;
  entries: TranscriptEntry[];
}

export interface LiveSessionSummary {
  id: string;
  provider: RealtimeProvider;
  startedAt: number;
  endedAt: number | null;
  entryCount: number;
  preview: string;
}
