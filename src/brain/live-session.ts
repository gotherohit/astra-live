import type { ScreenCaptureService } from '../capture/screen';
import type { ResolvedCredentials } from '../config/astra-creds';
import type { Win32Driver } from '../driver/win32';
import type { OverlayBridge } from '../main/overlay-bridge';
import type { TranscriptStore } from '../sessions/transcript-store';
import { scrubSecrets } from '../shared/sanitize';
import type {
  ActivityStepStatus,
  BrainMode,
  OrbState,
  RealtimeProvider,
  ScreenFrame
} from '../shared/types';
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

function isQuotaError(text: string): boolean {
  return /quota|resource_exhausted|429|1008|rate.?limit|billing/i.test(text);
}

export interface LiveSessionDeps {
  driver: Win32Driver;
  capture: ScreenCaptureService;
  overlay: OverlayBridge;
  transcripts?: TranscriptStore;
  onStateChange: (state: OrbState, statusText: string, subStatusText?: string) => void;
  onActivityUpdate?: (id: string, label: string, status: ActivityStepStatus) => void;
  onAudioOutput: (pcm16Base64: string, sampleRate: number) => void;
  onAudioStop: () => void;
  onSpeakingChange: (speaking: boolean) => void;
  onSessionClosed: (reason: string) => void;
}

/**
 * Coordinates the Voice Ear (`gemini-live-1` or OpenAI Realtime) and optional
 * Smart Vision Action Brain (`TaskPlanner`: Gemini Vision, ChatGPT Subscription
 * via Codex app-server, or Antigravity CLI), with true mid-action steerability.
 */
export class LiveSessionManager {
  private readonly deps: LiveSessionDeps;
  private readonly guard = new SafetyGuard();
  private readonly executor: ActionExecutor;
  private readonly planner: TaskPlanner;

  private client: RealtimeClient | null = null;
  private sttEar: SttEarSession | null = null;
  private wsEar: WhisperWsEarSession | null = null;
  private grounder: VisualGrounder | null = null;
  private creds: ResolvedCredentials | null = null;
  private brainMode: BrainMode = 'gemini-vision';
  private unsubscribeFrame: (() => void) | null = null;
  private referenceBitmap: Uint8Array | null = null;
  private referenceDisplay: ScreenFrame['display'] | null = null;
  private activeAbort: AbortController | null = null;
  private activeCallId: string | null = null;
  private voiceRepliesEnabled = false;
  private textBuffer = '';
  private lastSpokenNorm = '';
  private lastSpokenAt = 0;

  constructor(deps: LiveSessionDeps) {
    this.deps = deps;
    this.executor = new ActionExecutor({
      driver: deps.driver,
      capture: deps.capture,
      overlay: deps.overlay,
      guard: this.guard,
      getReferenceBitmap: () => this.referenceBitmap,
      setReferenceBitmap: (bm, display) => {
        this.referenceBitmap = bm;
        if (display) this.referenceDisplay = display;
      },
      getReferenceDisplay: () => this.referenceDisplay,
      // Skip redundant extra VisualGrounder REST call when a dedicated Smart Vision Brain is active
      getGrounder: () => (this.brainMode === 'direct' ? this.grounder : null),
      getCachedControls: () => this.planner.getCachedControls(),
      onStateChange: deps.onStateChange
    });

    this.planner = new TaskPlanner({
      capture: deps.capture,
      executor: this.executor,
      setReferenceState: (bm, display) => {
        this.referenceBitmap = bm;
        this.referenceDisplay = display;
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

  getInputSampleRate(): number {
    if (this.sttEar) return this.sttEar.sampleRate;
    if (this.wsEar) return this.wsEar.sampleRate;
    return this.client?.inputSampleRate ?? 16000;
  }

  setBrainMode(mode: BrainMode, creds: ResolvedCredentials): void {
    this.brainMode = mode;
    this.creds = creds;
    this.planner.prewarm(mode);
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
    this.planner.stop();
    if (this.activeAbort && !this.activeAbort.signal.aborted) {
      this.activeAbort.abort();
    }
    this.stopSpeaking();
  }

  async start(
    provider: RealtimeProvider,
    creds: ResolvedCredentials,
    voiceRepliesEnabled: boolean,
    brainMode: BrainMode = 'gemini-vision'
  ): Promise<void> {
    this.stop();
    this.creds = creds;
    this.brainMode = brainMode;
    this.voiceRepliesEnabled = voiceRepliesEnabled;
    this.guard.resetLoopTracker();
    this.textBuffer = '';

    // Local Whisper Streaming WebSocket Ear (continuous PCM16 over ws://)
    if (provider === 'whisper-ws') {
      const effectiveBrain: Exclude<BrainMode, 'direct'> =
        brainMode === 'direct' ? 'chatgpt-sub' : brainMode;
      this.brainMode = effectiveBrain;
      this.grounder = null;
      this.planner.prewarm(effectiveBrain);
      const brainLabel = getBrainDisplayName(effectiveBrain);

      this.wsEar = new WhisperWsEarSession({
        wsUrl: creds.whisperWsUrl,
        onConnected: () => {
          this.deps.transcripts?.startSession(provider);
          this.deps.onStateChange('listening', 'Listening (Whisper WS)…');
          this.deps.overlay.showCaption({
            text: `Ready — Whisper Streaming WS + ${brainLabel} Brain active`,
            tone: 'info',
            ttlMs: 2600
          });
        },
        onPartial: (partial) => {
          if (!this.planner.isRunning()) {
            this.deps.onStateChange('listening', partial.slice(-56));
          }
          this.deps.overlay.showCaption({
            text: `🎙 ${partial.slice(-100)}`,
            tone: 'info',
            ttlMs: 1800
          });
        },
        onTranscript: (text) => {
          this.handleSttTranscript(text, 'Whisper WS', effectiveBrain, creds);
        },
        onDisconnected: (reason) => {
          this.abortCurrentAction();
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

      this.deps.onStateChange('listening', 'Connecting Whisper WS…');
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
      this.planner.prewarm(effectiveBrain);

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
        groqApiKey: creds.groqApiKey,
        openaiApiKey: creds.openaiApiKey,
        onStatus: (statusText) => {
          if (!this.planner.isRunning()) {
            this.deps.onStateChange('listening', statusText);
          }
        },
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
      this.deps.onStateChange('listening', `Listening (${earLabel})…`);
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
    this.planner.prewarm(brainMode);

    const callbacks = {
      onConnected: () => {
        this.deps.transcripts?.startSession(provider);
        const brainLabel = getBrainDisplayName(brainMode);
        this.deps.onStateChange('listening', `Listening (${brainLabel})…`);
        this.deps.overlay.showCaption({
          text: `Ready — Voice Ear + ${brainLabel} Brain active`,
          tone: 'info',
          ttlMs: 2200
        });
      },
      onDisconnected: (reason: string) => {
        this.abortCurrentAction();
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
      onToolCall: (call: ToolCallRequest) => {
        void this.handleToolCall(call);
      },
      onToolCallCancelled: (callIds: string[]) => {
        if (this.activeCallId && callIds.includes(this.activeCallId)) {
          this.abortCurrentAction();
          this.deps.overlay.showCaption({
            text: 'Pivoting to your new instruction…',
            tone: 'info',
            ttlMs: 1800
          });
        }
      },
      onInterrupted: () => {
        // Barge-in: stop speaking immediately; if running direct tool call abort it.
        // In earMode, keep TaskPlanner alive until the ear emits steer_task/stop_task.
        this.stopSpeaking();
        if (this.brainMode === 'direct') {
          this.abortCurrentAction();
          this.deps.onStateChange('listening', 'Listening…');
        }
      },
      onAudioOutput: (pcm16Base64: string, sampleRate: number) => {
        if (!this.voiceRepliesEnabled) return;
        this.deps.onSpeakingChange(true);
        this.deps.onAudioOutput(pcm16Base64, sampleRate);
      },
      onTextOutput: (text: string) => {
        this.textBuffer += text;
        const clean = this.textBuffer.trim();
        if (clean.length > 0 && !this.planner.isRunning()) {
          this.deps.overlay.showCaption({
            text: clean.slice(-110),
            tone: 'info',
            ttlMs: 2600
          });
        }
      },
      onTurnComplete: () => {
        const flushed = this.textBuffer.trim();
        if (flushed) {
          this.deps.transcripts?.appendEntry({ role: 'assistant', text: flushed });
        }
        this.textBuffer = '';
        this.deps.onSpeakingChange(false);
        if (this.isConnected() && !this.activeCallId && !this.planner.isRunning()) {
          this.deps.onStateChange('listening', 'Listening…');
        }
      }
    };

    this.client =
      provider === 'gemini'
        ? new GeminiLiveClient({
            apiKey,
            model: creds.geminiModel,
            voiceRepliesEnabled,
            earMode,
            callbacks
          })
        : new OpenAIRealtimeClient({
            apiKey,
            model: creds.openaiModel,
            voiceRepliesEnabled,
            earMode,
            callbacks
          });

    this.deps.onStateChange('listening', `Connecting to ${provider}…`);
    await this.client.connect();

    // Only stream 1 fps frames to the Realtime WebSocket in Direct mode.
    // In Ear+Brain mode, TaskPlanner captures crisp on-demand frames + UIA maps per step.
    if (!earMode) {
      try {
        const initial = await this.deps.capture.captureNow();
        this.referenceBitmap = initial.bitmap;
        this.referenceDisplay = initial.frame.display;
        this.client.sendScreenFrame(initial.frame);
      } catch {
        // ignore initial frame error
      }

      this.unsubscribeFrame = this.deps.capture.onFrame((frame: ScreenFrame) => {
        if (this.activeCallId) return;
        this.referenceDisplay = frame.display;
        this.client?.sendScreenFrame(frame);
      });
    }
  }

  sendAudioChunk(pcm16Base64: string): void {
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
  async runTextInstruction(text: string, brainMode: BrainMode, creds: ResolvedCredentials): Promise<void> {
    const trimmed = text.trim();
    if (!trimmed) return;
    this.creds = creds;
    this.brainMode = brainMode;
    this.grounder = creds.geminiApiKey ? new VisualGrounder(creds.geminiApiKey) : null;
    this.deps.transcripts?.appendEntry({ role: 'user', text: trimmed });

    if (this.deps.overlay.hasPendingClarification()) {
      this.deps.overlay.resolvePendingClarification(trimmed);
      return;
    }

    if (brainMode !== 'direct') {
      await this.launchBrainTask(trimmed, brainMode, creds);
      return;
    }

    if (this.client?.isConnected()) {
      this.deps.onStateChange('thinking', 'Thinking…', trimmed.slice(0, 64));
      this.client.sendTextMessage(trimmed);
    }
  }

  stop(): void {
    this.abortCurrentAction();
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
    this.referenceBitmap = null;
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

    // If an approval card is waiting, allow spoken "yes/approve" or "no/deny"
    if (this.deps.overlay.hasPendingApproval()) {
      if (/^(yes|yeah|yep|approve|approved|confirm|ok|okay|go ahead|proceed)[.!?\s]*$/i.test(clean)) {
        console.log(`[Approval] Approved by voice: "${clean}"`);
        this.deps.overlay.resolvePendingApproval(true);
        return;
      }
      if (/^(no|nope|deny|denied|cancel|stop|reject)[.!?\s]*$/i.test(clean)) {
        console.log(`[Approval] Denied by voice: "${clean}"`);
        this.deps.overlay.resolvePendingApproval(false);
        return;
      }
    }

    // If a persistent clarification prompt (e.g. booking dates) is waiting on screen,
    // let the user answer it hands-free by speaking!
    if (this.deps.overlay.hasPendingClarification()) {
      const isCancel = /^(cancel|stop|never\s*mind|dismiss)[.!?\s]*$/i.test(clean);
      console.log(`[Clarification] Resolved by voice: "${isCancel ? '<cancelled>' : clean}"`);
      this.deps.overlay.resolvePendingClarification(isCancel ? null : clean);
      if (!isCancel) {
        this.deps.overlay.showCaption({
          text: `Answered: "${clean.slice(0, 80)}"`,
          tone: 'info',
          ttlMs: 2000
        });
      }
      return;
    }

    if (/^(stop|cancel|abort|pause|never\s*mind)[.!?\s]*$/i.test(clean)) {
      this.planner.stop();
      this.deps.overlay.showCaption({ text: 'Stopped', tone: 'paused', ttlMs: 1800 });
      this.deps.onStateChange('listening', `Listening (${earLabel})…`);
      return;
    }

    // Deduplicate identical repeated voice transcripts within 4 seconds (e.g. "Open, Chrome." / "Open Chrome.")
    const norm = clean.toLowerCase().replace(/[^a-z0-9\s]/g, '').replace(/\s+/g, ' ').trim();
    const now = Date.now();
    if (norm && norm === this.lastSpokenNorm && now - this.lastSpokenAt < 4000) {
      return;
    }
    this.lastSpokenNorm = norm;
    this.lastSpokenAt = now;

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
    creds: ResolvedCredentials
  ): Promise<void> {
    this.deps.onStateChange('acting', goal.slice(0, 52), `Brain: ${mode}`);
    try {
      const summary = await this.planner.runTask(goal, mode, creds);
      this.deps.transcripts?.appendEntry({ role: 'assistant', text: summary });
      if (summary && summary !== 'Aborted' && summary !== 'Interrupted by user') {
        const looksLikeQuestion =
          summary.trim().endsWith('?') ||
          /\b(which date|what date|travel date|check[- ]?in|please specify|please confirm|let me know|could you confirm|did you mean)\b/i.test(
            summary
          );

        if (looksLikeQuestion) {
          this.deps.onStateChange('waiting_approval', 'Waiting for your reply…', summary.slice(0, 64));
          const reply = await this.deps.overlay.requestClarification({
            id: `followup-${Date.now()}`,
            title: 'Astra needs your input',
            message: summary,
            placeholder: 'Type or speak your answer…'
          });
          if (reply.text && reply.text.trim()) {
            const followUp = `Continuing task "${goal}". You asked: "${summary}". User replied: "${reply.text.trim()}"`;
            await this.launchBrainTask(followUp, mode, creds);
            return;
          }
          this.deps.onStateChange(this.isConnected() ? 'listening' : 'idle', 'Listening…');
          return;
        }

        this.deps.overlay.showCaption({ text: summary.slice(0, 110), tone: 'success', ttlMs: 2800 });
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

      if (!goal.trim() || !this.creds || this.brainMode === 'direct') {
        this.client?.sendToolResult({
          callId: call.callId,
          name: call.name,
          ok: false,
          message: 'No task goal or brain configured.'
        });
        return;
      }

      if (this.deps.overlay.hasPendingClarification()) {
        this.deps.overlay.resolvePendingClarification(goal.trim());
        this.client?.sendToolResult({
          callId: call.callId,
          name: call.name,
          ok: true,
          message: `Passed user reply "${goal.trim()}" to active prompt.`
        });
        return;
      }

      if (call.name === 'steer_task') {
        this.deps.overlay.showCaption({
          text: `Pivoting: ${goal.slice(0, 80)}`,
          tone: 'acting',
          ttlMs: 2200
        });
      }

      // Reply immediately to the Voice Ear so it keeps listening for further steering/stop
      this.client?.sendToolResult({
        callId: call.callId,
        name: call.name,
        ok: true,
        message: `Delegated to ${this.brainMode} brain: "${goal}". Keep listening silently for user steering or stop.`
      });

      void this.launchBrainTask(goal, this.brainMode, this.creds);
      return;
    }

    if (call.name === 'stop_task') {
      this.planner.stop();
      this.deps.overlay.showCaption({ text: 'Stopped', tone: 'paused', ttlMs: 1800 });
      this.deps.onStateChange(this.isConnected() ? 'listening' : 'idle', 'Stopped');
      this.client?.sendToolResult({
        callId: call.callId,
        name: call.name,
        ok: true,
        message: 'Stopped active desktop task.'
      });
      return;
    }

    // Direct tool execution (used in 'direct' mode or for show_caption / stop_session)
    if (this.activeAbort && !this.activeAbort.signal.aborted) {
      this.activeAbort.abort();
    }

    const abortController = new AbortController();
    this.activeAbort = abortController;
    this.activeCallId = call.callId;

    const stepLabel =
      typeof call.args.label === 'string' && call.args.label.trim()
        ? `${call.name}: ${call.args.label.trim()}`
        : call.name;
    this.deps.onActivityUpdate?.(call.callId, stepLabel, 'active');

    try {
      const result = await this.executor.execute(call, abortController.signal);
      this.deps.onActivityUpdate?.(call.callId, stepLabel, result.ok ? 'done' : 'error');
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
      this.client?.sendToolResult(result);
    } finally {
      if (this.activeCallId === call.callId) {
        this.activeCallId = null;
        this.activeAbort = null;
      }
      if (this.isConnected() && !abortController.signal.aborted && !this.planner.isRunning()) {
        this.deps.onStateChange('listening', 'Listening…');
      }
    }
  }
}
