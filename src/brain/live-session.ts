import { isModelGone, modelList } from '../config/model-list';
import type { ScreenCaptureService } from '../capture/screen';
import type { ResolvedCredentials } from '../config/astra-creds';
import { acknowledges, closesDrawing, isQuestion, parseApproval } from './replies';
import { UiMap } from '../driver/ui-map';
import type { Win32Driver } from '../driver/win32';
import type { OverlayBridge } from '../main/overlay-bridge';
import type { TranscriptStore } from '../sessions/transcript-store';
import { scrubSecrets } from '../shared/sanitize';
import type {
  ActivityStepStatus,
  BrainMode,
  AskMode,
  OrbState,
  RealtimeProvider,
  ScreenFrame
} from '../shared/types';
import { findEarlyAction } from './early-start';
import { pickSmallModel, wasSaidToAstra } from './for-me';
import { getWorkingWindow } from '../driver/windows-win32';
import { pickImageService } from './create-image';
import { AskPolicy, parseAskCommand } from './ask-policy';
import { ActionExecutor } from './executor';
import { GeminiLiveClient } from './gemini-live';
import { VisualGrounder } from './grounder';
import { SafetyGuard } from './guard';
import { OpenAIRealtimeClient } from './openai-realtime';
import { SttEarSession } from './stt-ear';
import { TaskPlanner } from './task-planner';
import type { RealtimeClient, ToolCallRequest } from './types';
import { WhisperWsEarSession } from './whisper-ws-ear';

function isSttEarProvider(provider: RealtimeProvider): boolean {
  return (
    provider === 'whisper-local' ||
    provider === 'groq-stt' ||
    provider === 'openai-stt'
  );
}

function getBrainDisplayName(mode: BrainMode): string {
  switch (mode) {
    case 'chatgpt-sub':
      return 'ChatGPT Sub';
    case 'openai-api':
      return 'OpenAI API';
    case 'claude-api':
      return 'Claude';
    case 'openrouter-api':
      return 'OpenRouter';
    case 'custom-api':
      return 'Custom API';
    case 'antigravity':
      return 'Antigravity';
    case 'gemini-vision':
      return 'Gemini Vision';
    default:
      return 'Direct';
  }
}

/** The live service withdrew the call and expects no answer to it. */
const CANCELLED = 'cancelled by the live service';
const LEAD_IN = /^(?:(?:and|now|then|so|okay|ok|please|hey|astra|can you|could you|would you)[\s,]+)*/i;
/** Begins with something to do; remarks to other people in the room mostly do not. */
const REQUEST = new RegExp(
  LEAD_IN.source +
    '(?:explain|teach|point|highlight|mark|circle|open|launch|start|close|draw|paint|write|type|click|press|select|choose|search|find|look up|go to|switch|show|play|pause|scroll|create|make|add|copy|paste|fill|book|save|download|minimi[sz]e|maximi[sz]e|move|read|summari[sz]e|compare)\\b.*\\S',
  'i'
);
/** Nobody reads a card and answers it faster; such words were about something else. */
const CARD_READ_MS = 700;
/** Silence after which spoken pieces count as the whole reply. */
const REPLY_PAUSE_MS = 700;
const ANSWER_PAUSE_MS = 1500;
/** Speaking even one word, and the pause that ends it, takes longer. */
const ECHO_MS = 1200;
/** Silence sent after listening is switched off, so that the last sentence still ends. */
const MUTE_TAIL_MS = 2000;
/** Gemini hangs up after about two minutes without any sound, so a little silence follows. */
const MUTE_ALIVE_MS = 1000;
/** Time to add something before "Mute while working" switches listening off. */
const MUTE_AFTER_MS = 1500;
/** Someone who repeats words that were ignored meant them. */
const REPEAT_MS = 20000;
/** Sooner than this it is the same sentence, reported twice by the live model. */
const SAME_SENTENCE_MS = 1500;
/** The live model's steps follow each other within this time. */
const CHAIN_MS = 8000;
const STOP_WORDS = /^\s*(?:stop|cancel|abort|never\s*mind)[.!\s]*$/i;

function wordsOf(text: string): string[] {
  return text.toLowerCase().split(/[^\p{L}\p{M}\p{N}]+/u).filter(Boolean);
}

/** Mostly the same words. Recognition rarely writes a sentence twice in the same way. */
export function saysSame(a: string, b: string): boolean {
  const [x, y] = [new Set(wordsOf(a)), new Set(wordsOf(b))];
  if (x.size === 0 || y.size === 0) return false;
  return [...x].filter((w) => y.has(w)).length / Math.max(x.size, y.size) >= 0.6;
}

/** Long enough to read: about 16 letters a second. */
function readingTime(text: string): number {
  return Math.max(2800, Math.min(9000, 1500 + text.length * 60));
}

function isQuotaError(text: string): boolean {
  return /quota|resource_exhausted|429|1008|rate.?limit|billing/i.test(text);
}

export interface LiveSessionDeps {
  driver: Win32Driver;
  capture: ScreenCaptureService;
  overlay: OverlayBridge;
  transcripts?: TranscriptStore;
  /** File name of the local speech model in use; empty when unknown. */
  whisperModel?: () => string;
  onStateChange: (state: OrbState, statusText: string, subStatusText?: string) => void;
  onActivityUpdate?: (id: string, label: string, status: ActivityStepStatus) => void;
  onAudioOutput: (pcm16Base64: string, sampleRate: number) => void;
  onAudioStop: () => void;
  onSpeakingChange: (speaking: boolean) => void;
  onSessionClosed: (reason: string) => void;
  onMuteChange?: (muted: boolean) => void;
}

/**
 * Coordinates the Voice Ear (`gemini-live-1` or OpenAI Realtime) and optional
 * Smart Vision Action Brain (`TaskPlanner`: Gemini Vision, ChatGPT Subscription
 * via Codex app-server, or Antigravity CLI), with true mid-action steerability.
 */
export class LiveSessionManager {
  private readonly deps: LiveSessionDeps;
  private readonly guard = new SafetyGuard();
  private readonly policy = new AskPolicy();
  private readonly uiMap = new UiMap();
  private readonly executor: ActionExecutor;
  private readonly planner: TaskPlanner;

  private client: RealtimeClient | null = null;
  private sttEar: SttEarSession | null = null;
  private wsEar: WhisperWsEarSession | null = null;
  private grounder: VisualGrounder | null = null;
  private creds: ResolvedCredentials | null = null;
  private brainMode: BrainMode = 'gemini-vision';
  private unsubscribeFrame: (() => void) | null = null;
  /** Actions of the live model that are running or waiting, in the order it asked for them. */
  private readonly liveCalls = new Map<string, AbortController>();
  private liveQueue: Promise<void> = Promise.resolve();
  /** Waiting actions that were planned before an earlier one failed. */
  private readonly outdated = new Set<string>();
  private actedThisTurn = false;
  /** One early action per spoken request. */
  private earlyUsed = false;
  private voiceRepliesEnabled = false;
  private textBuffer = '';
  /** Words heard since the open card appeared. */
  private replyWords = '';
  private replyTo: string | null = null;
  private replyTimer: NodeJS.Timeout | null = null;
  private repliedAt = 0;
  private askedToCloseAt = 0;
  private heardBuffer = '';
  private lastSpokenNorm = '';
  private lastSpokenAt = 0;
  /** Nothing was heard, and the live model began a new turn, since it last handed something over. */
  private echoing = false;

  private muted = false;
  /** Switched off by "Mute while working", so it comes back on when the task ends. */
  private mutedForTask = false;
  private muteTailMs = 0;
  private muteSkippedMs = 0;
  private muteTimer: NodeJS.Timeout | null = null;
  private muteWhileWorking = false;
  private heardAt = 0;
  private brainTasks = 0;

  private noisyRoom = false;
  private provider: RealtimeProvider = 'gemini';
  /** Rises with every stop, so that words still being checked are dropped. */
  private stops = 0;
  private checks: Promise<unknown> = Promise.resolve();
  private lastIgnored: { words: string; at: number } | null = null;
  /** What was heard in this turn of the live model; it outlives heardBuffer. */
  private turnWords = '';
  private turnVerdict: Promise<boolean> | null = null;
  private chainUntil = 0;
  private question = '';

  constructor(deps: LiveSessionDeps) {
    this.deps = deps;
    modelList.onSwitch = (from, to) =>
      deps.overlay.showCaption({ text: `${from} is no longer available, so I’m using ${to}`, tone: 'info', ttlMs: 7000 });
    this.executor = new ActionExecutor({
      driver: deps.driver,
      capture: deps.capture,
      overlay: deps.overlay,
      guard: this.guard,
      policy: this.policy,
      uiMap: this.uiMap,
      hasNewWords: () => this.planner.hasNewWords(),
      // Skip redundant extra VisualGrounder REST call when a dedicated Smart Vision Brain is active
      getGrounder: () => (this.brainMode === 'direct' ? this.grounder : null),
      getImageService: () => pickImageService(this.creds),
      onStateChange: deps.onStateChange
    });

    this.planner = new TaskPlanner({
      capture: deps.capture,
      executor: this.executor,
      uiMap: this.uiMap,
      onFirstAction: (ms) => {
        console.log(`[Timing] Request to first action: ${ms} ms`);
        this.deps.transcripts?.appendEntry({ role: 'system', text: `First action after ${ms} ms` });
      },
      onStatus: (text) => {
        this.deps.overlay.showCaption({ text, tone: 'info', ttlMs: 2600 });
      },
      onActivityUpdate: (id, label, status) => {
        this.deps.onActivityUpdate?.(id, label, status);
      }
    });
  }

  isConnected(): boolean {
    return (
      (this.client?.isConnected() ?? false) ||
      (this.sttEar?.isActive() ?? false) ||
      (this.wsEar?.isActive() ?? false)
    );
  }

  isTaskRunning(): boolean {
    return this.planner.isRunning();
  }

  listCodexModels(): Promise<{ models: string[]; error?: string }> {
    return this.planner.listCodexModels();
  }

  /** A task is running, waiting for an answer, or the live model is acting. */
  isBusy(): boolean {
    return this.brainTasks > 0 || this.planner.isRunning() || this.liveCalls.size > 0;
  }

  isMuted(): boolean {
    return this.muted;
  }

  /** Stops or resumes using the microphone. The connection and a running task are left alone. */
  setMuted(muted: boolean, forTask = false): void {
    this.stopMuteTimer();
    this.mutedForTask = muted && forTask;
    if (muted === this.muted) return;
    this.muted = muted;
    this.muteTailMs = muted ? MUTE_TAIL_MS : 0;
    this.deps.onMuteChange?.(muted);
  }

  setMuteWhileWorking(on: boolean): void {
    this.muteWhileWorking = on;
    if (on) this.muteSoon();
    else {
      this.stopMuteTimer();
      if (this.mutedForTask) this.setMuted(false);
    }
  }

  setNoisyRoom(on: boolean): void {
    this.noisyRoom = on;
  }

  /** Stopped tasks take a moment to end; they no longer count, and words being checked are dropped. */
  private dropTasks(): void {
    this.stops++;
    this.brainTasks = 0;
    this.chainUntil = 0;
    this.taskEnded();
  }

  private taskEnded(): void {
    this.stopMuteTimer();
    if (this.mutedForTask) this.setMuted(false);
  }

  private stopMuteTimer(): void {
    if (this.muteTimer) clearTimeout(this.muteTimer);
    this.muteTimer = null;
  }

  private muteSoon(waited = 0): void {
    if (!this.muteWhileWorking || this.muted || this.brainTasks === 0 || !this.isConnected()) return;
    this.stopMuteTimer();
    this.muteTimer = setTimeout(() => {
      this.muteTimer = null;
      if (this.brainTasks === 0) return;
      // Not in the middle of a sentence, but a TV must not keep it open for ever.
      if (Date.now() - this.heardAt < 1000 && waited < 3) this.muteSoon(waited + 1);
      else this.setMuted(true, true);
    }, MUTE_AFTER_MS);
  }

  /** The service closed the connection, as Gemini does after some minutes. A task does not need it. */
  private voiceLost(): void {
    for (const controller of this.liveCalls.values()) controller.abort();
    this.stopSpeaking();
    this.setMuted(false);
  }

  /** A task that is still running keeps its own status. */
  private showIdle(text: string): void {
    if (!this.isBusy()) this.deps.onStateChange('listening', text);
  }

  getInputSampleRate(): number {
    if (this.sttEar) return this.sttEar.sampleRate;
    if (this.wsEar) return this.wsEar.sampleRate;
    return this.client?.inputSampleRate ?? 16000;
  }

  setBrainMode(mode: BrainMode, creds: ResolvedCredentials): void {
    this.brainMode = mode;
    this.creds = creds;
    this.planner.prewarm(mode, creds);
  }

  setVoiceRepliesEnabled(enabled: boolean): void {
    this.voiceRepliesEnabled = enabled;
    this.client?.setVoiceRepliesEnabled(enabled);
    if (!enabled) {
      this.stopSpeaking();
    }
  }

  stopSpeaking(): void {
    this.deps.onAudioStop();
    this.deps.onSpeakingChange(false);
  }

  abortCurrentAction(): void {
    this.dropTasks();
    this.planner.stop();
    for (const controller of this.liveCalls.values()) controller.abort();
    this.stopSpeaking();
  }

  /** Opens the voice connection. A task that was typed and is running goes on. */
  async start(
    provider: RealtimeProvider,
    creds: ResolvedCredentials,
    voiceRepliesEnabled: boolean,
    brainMode: BrainMode = 'gemini-vision'
  ): Promise<void> {
    if (this.isBusy()) this.closeEar();
    else {
      this.stop();
      this.guard.resetLoopTracker();
      this.uiMap.startTask();
      this.executor.reset();
    }
    this.creds = creds;
    this.provider = provider;
    this.brainMode = brainMode;
    this.voiceRepliesEnabled = voiceRepliesEnabled;
    this.textBuffer = '';
    this.heardBuffer = '';
    this.turnWords = '';
    this.turnVerdict = null;
    this.warmUp();

    // Local Whisper Streaming WebSocket Ear (continuous PCM16 over ws://)
    if (provider === 'whisper-ws') {
      const effectiveBrain: Exclude<BrainMode, 'direct'> =
        brainMode === 'direct' ? 'chatgpt-sub' : brainMode;
      this.brainMode = effectiveBrain;
      this.grounder = null;
      this.planner.prewarm(effectiveBrain, creds);
      const brainLabel = getBrainDisplayName(effectiveBrain);

      this.wsEar = new WhisperWsEarSession({
        wsUrl: creds.whisperWsUrl,
        onConnected: () => {
          this.deps.transcripts?.startSession(provider);
          this.showIdle('Listening (Whisper WS)…');
          this.deps.overlay.showCaption({
            text: `Ready — Whisper Streaming WS + ${brainLabel} Brain active`,
            tone: 'info',
            ttlMs: 2600
          });
        },
        ...this.earEvents(),
        onTranscript: (text) => {
          this.handleSttTranscript(text, 'Whisper WS', effectiveBrain, creds);
        },
        onDisconnected: (reason) => {
          this.voiceLost();
          this.deps.transcripts?.endSession(reason);
          this.deps.onSessionClosed(reason);
        },
        onError: (err) => {
          this.deps.overlay.showCaption({
            text: scrubSecrets(err.message),
            tone: 'warning',
            ttlMs: 4200
          });
        }
      });

      this.showIdle('Connecting Whisper WS…');
      await this.wsEar.connect();
      return;
    }

    // Quota-free STT Voice Ear mode (Local Whisper / Groq STT / OpenAI STT)
    if (isSttEarProvider(provider)) {
      if (provider === 'groq-stt' && !creds.groqApiKey) {
        throw new Error('No Groq API key configured. Open Settings to add one.');
      }
      if (provider === 'openai-stt' && !creds.openaiApiKey) {
        throw new Error('No OpenAI API key configured. Open Settings to add one.');
      }

      const effectiveBrain: Exclude<BrainMode, 'direct'> =
        brainMode === 'direct' ? 'chatgpt-sub' : brainMode;
      this.brainMode = effectiveBrain;
      this.grounder = null;
      this.planner.prewarm(effectiveBrain, creds);

      const backend =
        provider === 'whisper-local'
          ? 'whisper-local'
          : provider === 'groq-stt'
            ? 'groq'
            : 'openai';

      const earLabel =
        provider === 'whisper-local'
          ? 'Local Whisper'
          : provider === 'groq-stt'
            ? 'Groq STT'
            : 'OpenAI STT';

      const brainLabel = getBrainDisplayName(effectiveBrain);

      this.sttEar = new SttEarSession({
        backend,
        whisperServerUrl: creds.whisperServerUrl,
        whisperModel: this.deps.whisperModel,
        groqApiKey: creds.groqApiKey,
        openaiApiKey: creds.openaiApiKey,
        ...this.earEvents(),
        onTranscript: (text) => {
          this.handleSttTranscript(text, earLabel, effectiveBrain, creds);
        },
        onError: (err) => {
          const raw = scrubSecrets(err.message);
          const hint =
            provider === 'whisper-local' && /fetch failed|ECONNREFUSED/i.test(raw)
              ? `Local whisper-server not reachable at ${creds.whisperServerUrl}. Click Start in Settings or switch Ear to Groq STT.`
              : `STT error: ${raw}`;
          this.deps.overlay.showCaption({
            text: hint,
            tone: 'warning',
            ttlMs: 4500
          });
          if (!this.planner.isRunning()) {
            this.deps.onStateChange('listening', `Listening (${earLabel})…`);
          }
        }
      });

      this.sttEar.start();
      this.deps.transcripts?.startSession(provider);
      this.showIdle(`Listening (${earLabel})…`);
      this.deps.overlay.showCaption({
        text: `Ready — ${earLabel} + ${brainLabel} Brain active (zero Gemini quota)`,
        tone: 'info',
        ttlMs: 2600
      });
      return;
    }

    const apiKey = provider === 'gemini' ? creds.geminiApiKey : creds.openaiApiKey;
    if (!apiKey) {
      throw new Error(`No API key configured for ${provider}.`);
    }

    const earMode = brainMode !== 'direct';
    this.grounder = creds.geminiApiKey ? new VisualGrounder(creds.geminiApiKey) : null;
    this.planner.prewarm(brainMode, creds);

    const callbacks = this.liveCallbacks(provider, brainMode);

    this.showIdle(`Connecting to ${provider}…`);
    const chosen = provider === 'gemini' ? creds.geminiModel : creds.openaiModel;
    this.client = await modelList.use(
      provider === 'gemini' ? 'gemini-live' : 'openai-realtime',
      apiKey,
      async (model) => {
        // A model that is gone closes the connection: the next one is tried before anyone hears of it.
        const early: Array<() => void> = [];
        let open = false;
        const later = <T extends unknown[]>(tell: (...args: T) => void) => (...args: T) => {
          if (open) tell(...args);
          else early.push(() => tell(...args));
        };
        const options = {
          apiKey,
          model,
          voiceRepliesEnabled,
          earMode,
          callbacks: {
            ...callbacks,
            onConnected: () => {
              open = true;
              callbacks.onConnected();
            },
            onError: later(callbacks.onError),
            onDisconnected: later(callbacks.onDisconnected)
          }
        };
        const client = provider === 'gemini' ? new GeminiLiveClient(options) : new OpenAIRealtimeClient(options);
        this.client = client;
        try {
          await client.connect();
        } catch (error) {
          if (!isModelGone(error)) early.forEach((tell) => tell());
          throw error;
        }
        return client;
      },
      chosen === 'auto' ? undefined : chosen
    );

    // Only stream 1 fps frames to the Realtime WebSocket in Direct mode.
    // In Ear+Brain mode, TaskPlanner captures crisp on-demand frames + UIA maps per step.
    if (!earMode) {
      try {
        const initial = await this.deps.capture.captureNow();
        this.executor.setSeen(initial.bitmap, initial.frame.display, initial.live);
        this.client.sendScreenFrame(initial.frame);
      } catch {
        // ignore initial frame error
      }

      this.unsubscribeFrame = this.deps.capture.onFrame((frame, bitmap, live) => {
        if (this.liveCalls.size > 0 || (this.muted && !this.isBusy())) return;
        this.executor.setSeen(bitmap, frame.display, live);
        this.client?.sendScreenFrame(frame);
      });
    }
  }

  private liveCallbacks(provider: RealtimeProvider = 'gemini', brainMode: BrainMode = 'direct') {
    return {
      onConnected: () => {
        this.deps.transcripts?.startSession(provider);
        const brainLabel = getBrainDisplayName(brainMode);
        this.showIdle(`Listening (${brainLabel})…`);
        this.deps.overlay.showCaption({
          text: `Ready — Voice Ear + ${brainLabel} Brain active`,
          tone: 'info',
          ttlMs: 2200
        });
      },
      onDisconnected: (reason: string) => {
        this.voiceLost();
        this.cleanupFrameSub();
        this.deps.transcripts?.endSession(reason);
        if (provider === 'gemini' && isQuotaError(reason)) {
          this.deps.overlay.showCaption({
            text: 'Gemini Live quota reached — switch Ear to "Groq STT" or "Local Whisper" in the panel',
            tone: 'warning',
            ttlMs: 5200
          });
        }
        this.deps.onSessionClosed(reason);
      },
      onError: (err: Error) => {
        const msg = scrubSecrets(err.message);
        this.deps.overlay.showCaption({
          text:
            provider === 'gemini' && isQuotaError(msg)
              ? 'Gemini Live quota reached — switch Ear to "Groq STT" or "Local Whisper" in the panel'
              : `Live error: ${msg}`,
          tone: 'warning',
          ttlMs: 4500
        });
      },
      onInputTranscript: (text: string) => {
        if (!this.heardBuffer) {
          this.warmUp();
          this.earlyUsed = false;
          this.turnWords = '';
          this.turnVerdict = null;
        }
        this.heardBuffer += text;
        this.turnWords += text;
        this.echoing = false;
        this.showHearing(this.heardBuffer);
        if (!this.noisyRoom) this.dropQuestion();
        this.collectReply(text);
        // The live model reacts a moment later; "stop" must not wait for it.
        if (STOP_WORDS.test(this.heardBuffer) && (this.planner.isRunning() || this.liveCalls.size > 0)) {
          this.abortCurrentAction();
          this.deps.overlay.showCaption({ text: 'Stopped', tone: 'paused', ttlMs: 1800 });
          return;
        }
        this.startEarly(this.heardBuffer);
      },
      onToolCall: (call: ToolCallRequest) => {
        this.actedThisTurn = true;
        this.takeReply();
        this.flushHeard();
        void this.handleToolCall(call);
      },
      onToolCallCancelled: (callIds: string[]) => {
        const affected = callIds.filter((id) => this.liveCalls.has(id));
        for (const id of affected) this.liveCalls.get(id)?.abort(CANCELLED);
        if (affected.length > 0) {
          this.deps.overlay.showCaption({
            text: 'Pivoting to your new instruction…',
            tone: 'info',
            ttlMs: 1800
          });
        }
      },
      onInterrupted: () => {
        // The user is talking again. An action in progress is finished: what they say
        // may well add to it, and "stop" is recognised above.
        this.stopSpeaking();
      },
      onAudioOutput: (pcm16Base64: string, sampleRate: number) => {
        if (!this.voiceRepliesEnabled) return;
        this.deps.onSpeakingChange(true);
        this.deps.onAudioOutput(pcm16Base64, sampleRate);
      },
      onTextOutput: (text: string) => {
        this.textBuffer += text;
        const clean = this.textBuffer.trim();
        // Right after a card was answered, the model only comments on it.
        if (clean.length > 0 && !this.planner.isRunning() && !this.justReplied()) {
          this.deps.overlay.showCaption({
            text: clean.slice(-110),
            tone: 'info',
            ttlMs: readingTime(clean.slice(-110))
          });
        }
      },
      onTurnComplete: () => {
        this.echoing = true;
        this.takeReply();
        const ignored = this.actedThisTurn || this.textBuffer.trim() ? '' : this.heardBuffer.trim();
        this.actedThisTurn = false;
        const onlyMode = this.flushHeard();
        if (ignored && !onlyMode) void this.rescue(ignored);
        if (ignored && this.noisyRoom && parseAskCommand(ignored)?.whole) void this.turnIsForMe(ignored);
        if (!this.turnWords) this.turnVerdict = null;
        const flushed = this.textBuffer.trim();
        if (flushed) {
          this.deps.transcripts?.appendEntry({ role: 'assistant', text: flushed });
        }
        this.textBuffer = '';
        this.deps.onSpeakingChange(false);
        if (flushed && isQuestion(flushed) && !this.planner.isRunning() && !this.deps.overlay.openCard() && !this.justReplied()) {
          this.askInPassing(flushed);
          return;
        }
        if (this.isConnected() && this.liveCalls.size === 0 && !this.planner.isRunning()) {
          this.deps.onStateChange('listening', 'Listening…');
        }
      }
    };
  }

  sendAudioChunk(pcm16Base64: string): void {
    if (this.muted) {
      const silence = Buffer.alloc(Buffer.byteLength(pcm16Base64, 'base64'));
      const ms = (silence.length / 2 / this.getInputSampleRate()) * 1000;
      if (this.muteTailMs > 0) this.muteTailMs -= ms;
      else {
        this.muteSkippedMs += ms;
        if (this.muteSkippedMs < MUTE_ALIVE_MS) return;
        this.muteSkippedMs = 0;
      }
      pcm16Base64 = silence.toString('base64');
    }
    if (this.wsEar?.isActive()) {
      this.wsEar.pushAudioBase64(pcm16Base64);
      return;
    }
    if (this.sttEar?.isActive()) {
      this.sttEar.pushAudioBase64(pcm16Base64);
      return;
    }
    this.client?.sendAudioChunk(pcm16Base64);
  }

  /**
   * Executes a typed instruction directly on the Smart Vision Brain (even if voice is idle)
   * or sends it to the Direct Live WebSocket.
   */
  setAskMode(mode: AskMode): void {
    this.policy.setSetting(mode);
  }

  /** The user's own words. True when they only changed how often to ask. */
  private heardUser(text: string): boolean {
    const running = this.planner.isRunning() || this.liveCalls.size > 0;
    const command = this.policy.hear(text, running);
    if (!command) return false;
    const names = {
      careful: 'Careful: I ask before every change',
      balanced: 'Balanced: I ask before anything hard to undo',
      handsfree: 'Hands-free: I still ask before payments, passwords and system changes'
    };
    this.deps.overlay.showCaption({
      text: `${names[command.mode]} (${command.whole && !running ? 'next task' : 'this task'})`,
      tone: 'info',
      ttlMs: 3600
    });
    return command.whole;
  }

  async runTextInstruction(text: string, brainMode: BrainMode, creds: ResolvedCredentials): Promise<void> {
    const trimmed = text.trim();
    if (!trimmed) return;
    this.creds = creds;
    this.brainMode = brainMode;
    this.grounder = creds.geminiApiKey ? new VisualGrounder(creds.geminiApiKey) : null;
    this.deps.transcripts?.appendEntry({ role: 'user', text: trimmed });

    this.dropQuestion();
    if (this.answerFrom(trimmed, false)) return;
    if (this.heardUser(trimmed)) return;

    if (brainMode !== 'direct') {
      await this.launchBrainTask(trimmed, brainMode, creds);
      return;
    }

    if (this.client?.isConnected()) {
      this.deps.onStateChange('thinking', 'Thinking…', trimmed.slice(0, 64));
      this.executor.newRequest();
      this.chainUntil = Date.now() + CHAIN_MS;
      this.client.sendTextMessage(trimmed);
    }
  }

  stop(): void {
    this.deps.overlay.showQuestion(null);
    this.abortCurrentAction();
    this.closeEar();
    this.deps.capture.sleep();
  }

  private closeEar(): void {
    if (this.replyTimer) clearTimeout(this.replyTimer);
    this.replyTimer = null;
    this.setMuted(false);
    this.cleanupFrameSub();
    if (this.wsEar) {
      this.wsEar.stop();
      this.wsEar = null;
      this.deps.transcripts?.endSession('Stopped by user');
    }
    if (this.sttEar) {
      this.sttEar.stop();
      this.sttEar = null;
      this.deps.transcripts?.endSession('Stopped by user');
    }
    if (this.client) {
      this.client.disconnect();
      this.client = null;
    }
  }

  /** Before a request ends: opens the screen stream, and asks the app in front for its controls. */
  private warmUp(): void {
    this.deps.capture.wake();
    // Browsers only start describing their page after someone has asked once.
    if (!this.planner.isRunning()) void this.executor.warmControls().catch(() => {});
  }

  /** Feedback shared by every ear that recognises speech itself. */
  private earEvents() {
    return {
      onStatus: () => {},
      onSpeechStart: () => {
        this.earlyUsed = false;
        this.heardAt = Date.now();
        this.warmUp();
        if (!this.planner.isRunning()) this.deps.onStateChange('listening', 'Hearing you…');
      },
      onPartial: (text: string) => {
        this.showHearing(text);
        this.startEarly(text);
      },
      onUnheard: () => {
        this.deps.overlay.showCaption({
          text: 'Didn’t catch that — please say it again',
          tone: 'info',
          ttlMs: 2400
        });
        if (!this.planner.isRunning()) this.deps.onStateChange('listening', 'Listening…');
      },
      onDeadMic: () => {
        this.deps.overlay.showCaption({
          text: 'No sound from the microphone — is it muted, or is another one selected?',
          tone: 'warning',
          ttlMs: 6000
        });
      }
    };
  }

  /** Begins what is already certain and harmless while the user is still talking. */
  private startEarly(text: string): void {
    const { overlay } = this.deps;
    // Nobody has checked yet who is talking.
    if (this.noisyRoom) return;
    if (this.earlyUsed || this.liveCalls.size > 0) return;
    if (overlay.hasPendingApproval() || overlay.hasPendingClarification()) return;
    const call = findEarlyAction(text);
    if (!call || !this.planner.startEarly(call)) return;
    this.earlyUsed = true;
    console.log(`[Early] ${call.name} while the user is still speaking`);
  }

  /** The careful brain behind the live model uses the same provider and key. */
  private taskBrain(): Exclude<BrainMode, 'direct'> {
    if (this.brainMode !== 'direct') return this.brainMode;
    return this.client?.provider === 'openai' ? 'openai-api' : 'gemini-vision';
  }

  private showHearing(text: string): void {
    this.heardAt = Date.now();
    if (!this.planner.isRunning()) this.deps.onStateChange('listening', text.trim().slice(-56));
    // With a TV on, this would never leave the screen.
    if (this.noisyRoom && this.isBusy()) return;
    this.deps.overlay.showCaption({ text: `🎙 ${text.trim().slice(-100)}`, tone: 'info', ttlMs: 1800 });
  }

  /** The live model heard a request and neither acted nor answered: the brain takes it. */
  private async rescue(heard: string): Promise<void> {
    const { overlay } = this.deps;
    if (!this.creds || !REQUEST.test(heard) || this.planner.isRunning() || this.liveCalls.size > 0) return;
    if (overlay.hasPendingApproval() || overlay.hasPendingClarification()) return;
    if (this.noisyRoom && !(await this.turnIsForMe(heard))) return;
    console.log(`[Live] No reaction to "${heard}"; giving it to the ${this.taskBrain()} brain`);
    void this.launchBrainTask(heard.replace(LEAD_IN, ''), this.taskBrain(), this.creds);
  }

  /**
   * "Noisy room": were these words said to Astra Live? If not, they are shown with a button
   * to use them after all. Answers come in the order of the questions.
   */
  private isForMe(words: string, use: () => void = () => this.useAnyway(words)): Promise<boolean> {
    const { overlay } = this.deps;
    const { stops } = this;
    const again = this.lastIgnored;
    const age = Date.now() - (again?.at ?? 0);
    const repeated = again !== null && age > SAME_SENTENCE_MS && age < REPEAT_MS && saysSame(again.words, words);
    const verdict = repeated ? Promise.resolve(true) : this.askWhoIsMeant(words);
    const inOrder = this.checks.then(async () => {
      const forMe = await verdict;
      if (stops !== this.stops) return false;
      if (forMe) {
        this.lastIgnored = null;
        overlay.hideIgnored();
        this.dropQuestion();
        return true;
      }
      console.log(`[Noisy room] Ignored "${words}"`);
      this.lastIgnored = { words, at: Date.now() };
      this.deps.transcripts?.appendEntry({ role: 'system', text: `Ignored as background talk: ${words}` });
      overlay.showIgnored(words, use);
      return false;
    });
    this.checks = inOrder.catch(() => {});
    return inOrder;
  }

  private async askWhoIsMeant(words: string): Promise<boolean> {
    const { overlay } = this.deps;
    const model = this.creds
      ? pickSmallModel(this.provider, this.brainMode, this.creds, (q, signal) => this.planner.askChatGPT(q, signal))
      : null;
    const startedAt = Date.now();
    const answer = await wasSaidToAstra(
      words,
      {
        task: this.planner.getRunningGoal(),
        asked: (overlay.hasPendingClarification() ? overlay.openCard()?.asks : overlay.hasQuestion() ? this.question : null) ?? null,
        recent: this.planner.recentGoals(),
        window: model?.seesScreen ? (getWorkingWindow()?.title ?? null) : null
      },
      model?.ask ?? null
    );
    console.log(`[Noisy room] ${answer === null ? 'no answer' : answer ? 'for me' : 'not for me'} after ${Date.now() - startedAt} ms`);
    // Without an answer, only what clearly begins like a request counts.
    return answer ?? REQUEST.test(words);
  }

  /** The same for a live model, which may react to one sentence several times. */
  private turnIsForMe(words: string, use?: () => void): Promise<boolean> {
    this.turnVerdict ??= this.isForMe(words, use).then((forMe) => {
      if (forMe) this.heardUser(words);
      return forMe;
    });
    return this.turnVerdict;
  }

  private useAnyway(words: string): void {
    this.lastIgnored = null;
    this.heardUser(words);
    if (!this.creds) return;
    this.dropQuestion();
    void this.launchBrainTask(words, this.taskBrain(), this.creds);
  }

  /** The live model's own steps: only the first one after new words is checked. */
  private async mayAct(): Promise<boolean> {
    if (!this.noisyRoom || Date.now() < this.chainUntil) return true;
    // The transcript often arrives a moment after the model has reacted.
    for (let i = 0; !this.turnWords.trim() && i < 5; i++) await new Promise((r) => setTimeout(r, 100));
    const words = this.turnWords.trim();
    return !words || this.turnIsForMe(words);
  }

  /** True when the words were only about how often to ask. */
  private flushHeard(): boolean {
    const text = this.heardBuffer.trim();
    this.heardBuffer = '';
    if (!text) return false;
    this.deps.transcripts?.appendEntry({ role: 'user', text });
    this.executor.newRequest();
    // A TV must not change how often to ask: turnIsForMe passes the words on once they are checked.
    return !this.noisyRoom && !STOP_WORDS.test(text) && this.heardUser(text);
  }

  /** A question without a card: it stays until the user speaks, types or closes it. */
  private askInPassing(question: string): void {
    this.question = question;
    this.deps.overlay.showQuestion(question.slice(-240));
    this.deps.onStateChange('waiting_approval', 'Astra Live is asking you', question.slice(0, 64));
  }

  private dropQuestion(): void {
    if (!this.deps.overlay.hasQuestion()) return;
    this.deps.overlay.showQuestion(null);
    this.questionClosed();
  }

  questionClosed(): void {
    if (this.planner.isRunning() || this.deps.overlay.openCard()) return;
    this.deps.onStateChange(this.isConnected() ? 'listening' : 'idle', this.isConnected() ? 'Listening…' : 'Ready');
  }

  private justReplied(): boolean {
    return Date.now() - this.repliedAt < 4000;
  }

  /** A live model reports speech in pieces. A short pause after them ends the reply. */
  private collectReply(piece: string): void {
    const { overlay } = this.deps;
    const card = overlay.openCard();
    if (!card && !overlay.hasDrawing()) return;
    if (card) {
      if (card.id !== this.replyTo) {
        this.replyTo = card.id;
        this.replyWords = '';
      }
      if (Date.now() - card.since < CARD_READ_MS) return;
      this.replyWords += piece;
    } else {
      this.replyTo = null;
      this.replyWords = this.heardBuffer;
    }
    if (this.replyTimer) clearTimeout(this.replyTimer);
    const pause = overlay.hasPendingClarification() ? ANSWER_PAUSE_MS : REPLY_PAUSE_MS;
    this.replyTimer = setTimeout(() => this.takeReply(), pause);
  }

  private takeReply(): void {
    if (!this.replyTimer) return;
    clearTimeout(this.replyTimer);
    this.replyTimer = null;
    const words = this.replyWords.trim();
    this.replyWords = '';
    // A card that closed in the meantime took its answer with it.
    if (!words || (this.replyTo && this.deps.overlay.openCard()?.id !== this.replyTo)) return;
    if (!this.answerFrom(words)) return;
    this.repliedAt = Date.now();
    this.heardBuffer = '';
    this.deps.transcripts?.appendEntry({ role: 'user', text: words });
  }

  /** Uses the user's own words on the card or drawing that is open. True when they were only that. */
  private answerFrom(words: string, spoken = true): boolean {
    const { overlay } = this.deps;
    if (overlay.hasPendingApproval()) {
      const reply = parseApproval(words);
      if (reply === null) {
        overlay.showCaption({ text: 'Say “yes” or “no”, or use the card', tone: 'info', ttlMs: 2600 });
        return true;
      }
      console.log(`[Approval] ${reply} in the user's words: "${words}"`);
      const approved = reply === 'yes' || reply === 'yes-for-task';
      overlay.resolvePendingApproval(approved, reply === 'yes-for-task');
      this.muteSoon();
      if (approved) overlay.showCaption({ text: 'Approved', tone: 'success', ttlMs: 1600 });
      // "No, change it to Monday": the rest is a new request.
      return reply !== 'no-and-more';
    }
    if (overlay.hasPendingClarification()) {
      const cancelled = /^(cancel|stop|never\s*mind|dismiss)[.!?\s]*$/i.test(words);
      if (cancelled) overlay.resolvePendingClarification(null);
      else if (this.noisyRoom && spoken) {
        // Any words would fit this card, also those of a TV.
        const card = overlay.openCard()?.id;
        const use = () => {
          if (overlay.openCard()?.id === card) this.answerCard(words);
          else this.useAnyway(words);
        };
        void this.isForMe(words, use).then((forMe) => {
          if (forMe && overlay.openCard()?.id === card) this.answerCard(words);
        });
      } else this.answerCard(words);
      return true;
    }
    if (!overlay.hasDrawing()) return false;
    const asked = Date.now() - this.askedToCloseAt < 15000;
    this.askedToCloseAt = 0;
    const answer = asked ? parseApproval(words) : null;
    if (closesDrawing(words) || answer === 'yes' || answer === 'yes-for-task') {
      overlay.clearDrawing();
      return true;
    }
    if (asked) overlay.askToCloseDrawing(false);
    if (answer === 'no' || (asked && /^\s*(?:no[,\s]+)?(?:keep|leave)\b/i.test(words))) return true;
    if (!acknowledges(words)) return false;
    this.askedToCloseAt = Date.now();
    overlay.askToCloseDrawing(true);
    return true;
  }

  private answerCard(words: string): void {
    const { overlay } = this.deps;
    this.policy.hear(words, true);
    this.repliedAt = Date.now();
    overlay.resolvePendingClarification(words);
    overlay.showCaption({ text: `Answered: "${words.slice(0, 80)}"`, tone: 'info', ttlMs: 2000 });
    this.muteSoon();
  }

  private handleSttTranscript(
    text: string,
    earLabel: string,
    brain: Exclude<BrainMode, 'direct'>,
    creds: ResolvedCredentials
  ): void {
    const clean = text.trim();
    if (!clean) return;
    this.deps.transcripts?.appendEntry({ role: 'user', text: clean });

    if (!this.noisyRoom) this.dropQuestion();
    if (this.answerFrom(clean)) return;

    if (/^(stop|cancel|abort|pause|never\s*mind)[.!?\s]*$/i.test(clean)) {
      this.dropTasks();
      this.planner.stop();
      this.deps.overlay.showCaption({ text: 'Stopped', tone: 'paused', ttlMs: 1800 });
      this.deps.onStateChange('listening', `Listening (${earLabel})…`);
      return;
    }

    const use = () => {
      this.lastIgnored = null;
      this.dropQuestion();
      this.startSpoken(clean, brain, creds);
    };
    if (!this.noisyRoom) use();
    else {
      this.creds = creds;
      void this.isForMe(clean, use).then((forMe) => {
        if (forMe) use();
      });
    }
  }

  private startSpoken(clean: string, brain: Exclude<BrainMode, 'direct'>, creds: ResolvedCredentials): void {
    if (this.heardUser(clean)) return;
    this.deps.overlay.showCaption({
      text: `Heard: "${clean.slice(0, 90)}"`,
      tone: 'info',
      ttlMs: 2200
    });
    void this.launchBrainTask(clean, brain, creds);
  }

  dispose(): void {
    this.stop();
    this.planner.dispose();
    this.uiMap.dispose();
  }

  private cleanupFrameSub(): void {
    if (this.unsubscribeFrame) {
      this.unsubscribeFrame();
      this.unsubscribeFrame = null;
    }
  }

  private async launchBrainTask(
    goal: string,
    mode: Exclude<BrainMode, 'direct'>,
    creds: ResolvedCredentials,
    continues = false
  ): Promise<void> {
    const task = this.policy.currentTask();
    let added = false;
    const { stops } = this;
    this.brainTasks++;
    this.muteSoon();
    this.deps.onStateChange('acting', goal.slice(0, 52), `Brain: ${mode}`);
    try {
      const summary = await this.planner.runTask(goal, mode, creds);
      if (summary === null) {
        added = true;
        this.deps.overlay.showCaption({ text: `Added: “${goal.slice(0, 80)}”`, tone: 'acting', ttlMs: 2200 });
        return;
      }
      this.deps.transcripts?.appendEntry({ role: 'assistant', text: summary });
      if (summary && summary !== 'Aborted' && summary !== 'Interrupted by user') {
        if (isQuestion(summary)) {
          this.deps.onStateChange('waiting_approval', 'Waiting for your reply…', summary.slice(0, 64));
          const reply = await this.deps.overlay.requestClarification({
            id: `followup-${Date.now()}`,
            title: 'Astra Live needs your input',
            message: summary,
            placeholder: 'Type or speak your answer…'
          });
          if (reply.text && reply.text.trim()) {
            this.policy.hear(reply.text, true);
            const followUp = `Continuing task "${goal}". You asked: "${summary}". User replied: "${reply.text.trim()}"`;
            await this.launchBrainTask(followUp, mode, creds, true);
            return;
          }
          this.deps.onStateChange(this.isConnected() ? 'listening' : 'idle', 'Listening…');
          return;
        }

        this.deps.overlay.showCaption({ text: summary.slice(0, 110), tone: 'success', ttlMs: readingTime(summary.slice(0, 110)) });
        this.deps.onStateChange(
          this.isConnected() ? 'listening' : 'completed',
          this.isConnected() ? 'Listening…' : 'Done',
          summary.slice(0, 64)
        );
      } else {
        this.deps.onStateChange(this.isConnected() ? 'listening' : 'idle', 'Listening…');
      }
    } catch (err) {
      const msg = scrubSecrets(err instanceof Error ? err.message : String(err));
      console.error('[TaskPlanner] Error:', msg);
      this.deps.overlay.showCaption({ text: msg.slice(0, 120), tone: 'warning', ttlMs: 4200 });
      this.deps.onStateChange(this.isConnected() ? 'listening' : 'idle', 'Error', msg.slice(0, 64));
    } finally {
      if (stops === this.stops && --this.brainTasks === 0) this.taskEnded();
      // Words added to a running task belong to it: the task that is running ends it.
      if (!added && !continues) this.policy.endTask(task);
    }
  }

  private async handleToolCall(call: ToolCallRequest): Promise<void> {
    // Handle Ear-mode delegation tools immediately so the Voice Ear stays responsive!
    if (call.name === 'run_task' || call.name === 'steer_task') {
      const goal =
        typeof call.args.goal === 'string'
          ? call.args.goal
          : typeof call.args.instruction === 'string'
            ? call.args.instruction
            : '';

      if (!goal.trim() || !this.creds) {
        this.client?.sendToolResult({
          callId: call.callId,
          name: call.name,
          ok: false,
          message: 'No task goal or brain configured.'
        });
        return;
      }

      const alreadyAnswered = () => {
        if (!this.justReplied()) return false;
        this.client?.sendToolResult({
          callId: call.callId,
          name: call.name,
          ok: true,
          quiet: true,
          message: 'Nothing to do: the user was answering a card or closing the drawing, and that is done.'
        });
        return true;
      };
      if (alreadyAnswered()) return;

      // An approval card is only ever answered by the user, so there is nothing to check.
      if (this.noisyRoom && !this.deps.overlay.hasPendingApproval()) {
        const heard = this.turnWords.trim();
        if (!(await this.turnIsForMe(heard || goal, () => this.useAnyway(goal)))) return this.sayNotForMe(call);
        if (alreadyAnswered()) return;
      }

      if (this.deps.overlay.hasPendingClarification()) {
        this.deps.overlay.resolvePendingClarification(goal.trim());
        this.muteSoon();
        this.lastSpokenAt = Date.now();
        this.client?.sendToolResult({
          callId: call.callId,
          name: call.name,
          ok: true,
          quiet: true,
          message: `Passed user reply "${goal.trim()}" to active prompt.`
        });
        return;
      }

      if (this.deps.overlay.hasPendingApproval()) {
        this.client?.sendToolResult({
          callId: call.callId,
          name: call.name,
          ok: false,
          message: 'An approval card is open. Only the user can answer it, on the card.'
        });
        return;
      }

      // Nobody can say something new this soon: the model is reacting to our own answer.
      if (this.echoing && Date.now() - this.lastSpokenAt < ECHO_MS) {
        console.log(`[Live] Ignored a repeated ${call.name}`);
        this.lastSpokenAt = Date.now();
        this.client?.sendToolResult({
          callId: call.callId,
          name: call.name,
          ok: true,
          quiet: true,
          message: 'Already passed on. Wait for the user to speak.'
        });
        return;
      }
      this.echoing = false;

      const norm = goal.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
      const repeated = norm === this.lastSpokenNorm && Date.now() - this.lastSpokenAt < 4000;
      this.lastSpokenNorm = norm;
      this.lastSpokenAt = Date.now();
      if (repeated && this.planner.isRunning()) {
        this.client?.sendToolResult({
          callId: call.callId,
          name: call.name,
          ok: true,
          quiet: true,
          message: 'This request is already running.'
        });
        return;
      }

      // Reply immediately to the Voice Ear so it keeps listening for further steering/stop
      this.client?.sendToolResult({
        callId: call.callId,
        name: call.name,
        ok: true,
        quiet: true,
        message: `Delegated to ${this.taskBrain()} brain: "${goal}". Keep listening silently for user steering or stop.`
      });

      void this.launchBrainTask(goal, this.taskBrain(), this.creds);
      return;
    }

    if (call.name === 'stop_task') {
      this.dropTasks();
      this.planner.stop();
      this.deps.overlay.showCaption({ text: 'Stopped', tone: 'paused', ttlMs: 1800 });
      this.deps.onStateChange(this.isConnected() ? 'listening' : 'idle', 'Stopped');
      this.client?.sendToolResult({
        callId: call.callId,
        name: call.name,
        ok: true,
        quiet: true,
        message: 'Stopped active desktop task.'
      });
      return;
    }

    // The live model acts by itself. Calls may arrive several at a time: run them in order.
    const controller = new AbortController();
    this.liveCalls.set(call.callId, controller);
    const run = this.liveQueue.then(async () => {
      if (call.name !== 'show_caption' && !(await this.mayAct())) return this.sayNotForMe(call);
      this.chainUntil = Date.now() + CHAIN_MS;
      return this.runLiveCall(call, controller.signal);
    });
    this.liveQueue = run.catch(() => {}).then(() => {
      this.liveCalls.delete(call.callId);
      this.outdated.delete(call.callId);
      if (this.chainUntil > 0) this.chainUntil = Date.now() + CHAIN_MS;
    });
    await this.liveQueue;
    if (this.isConnected() && this.liveCalls.size === 0 && !this.planner.isRunning()) {
      this.deps.onStateChange('listening', 'Listening…');
    }
  }

  private sayNotForMe(call: ToolCallRequest): void {
    this.client?.sendToolResult({
      callId: call.callId,
      name: call.name,
      ok: true,
      quiet: true,
      message: 'Not done: this was background talk, not the user. Do nothing and wait for the user.'
    });
  }

  private async runLiveCall(call: ToolCallRequest, signal: AbortSignal): Promise<void> {
    if (this.planner.isRunning() && !['show_caption', 'stop_session'].includes(call.name)) {
      this.client?.sendToolResult({
        callId: call.callId,
        name: call.name,
        ok: false,
        message: 'Not done: a task is using the screen. Use steer_task to add to it or stop_task to stop it.'
      });
      return;
    }
    if (this.outdated.has(call.callId)) {
      this.client?.sendToolResult({
        callId: call.callId,
        name: call.name,
        ok: false,
        message: 'Not done: the action before it failed. Look at the screen first.'
      });
      return;
    }
    await this.planner.settleEarly();
    if (signal.reason === CANCELLED) return;
    const label =
      typeof call.args.label === 'string' && call.args.label.trim()
        ? `${call.name}: ${call.args.label.trim()}`
        : call.name;
    this.deps.onActivityUpdate?.(call.callId, label, 'active');
    const result = await this.executor.execute(call, signal);
    this.deps.onActivityUpdate?.(call.callId, label, result.ok ? 'done' : 'error');
    if (!result.ok) {
      for (const id of this.liveCalls.keys()) if (id !== call.callId) this.outdated.add(id);
    }
    this.deps.transcripts?.appendEntry({
      role: 'tool',
      toolName: call.name,
      ok: result.ok,
      text: result.message
    });
    if (result.stopSession) {
      this.deps.transcripts?.endSession(result.message);
      this.stop();
      this.deps.onSessionClosed(result.message);
      return;
    }
    if (result.finished) {
      this.deps.overlay.showCaption({ text: result.finished.slice(0, 110), tone: 'success', ttlMs: 2400 });
    }
    if (signal.reason !== CANCELLED) this.client?.sendToolResult(result);
  }
}
