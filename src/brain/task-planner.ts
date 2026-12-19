import { screen } from 'electron';
import type { ScreenCaptureService } from '../capture/screen';
import type { ResolvedCredentials } from '../config/astra-creds';
import { formatControlMapHints, snapshotActiveControls } from '../driver/uia-win32';
import { getActiveWindowTitle, listOpenWindows } from '../driver/windows-win32';
import type { BrainMode, DisplayMetrics, ScreenFrame } from '../shared/types';
import {
  AnthropicVisionBrain,
  OpenAICompatibleVisionBrain,
  resolveEffectiveBrainModel
} from './byok-brains';
import { CodexBrainClient } from './codex-brain';
import type { ActionExecutor } from './executor';
import { matchFastLocalIntent, normalizeVoiceCommand } from './fast-intent';
import type { ToolCallRequest, ToolExecutionResult } from './types';
import { AntigravityCliBrain, GeminiVisionBrain } from './vision-brain';

export interface TaskPlannerDeps {
  capture: ScreenCaptureService;
  executor: ActionExecutor;
  setReferenceState: (bitmap: Uint8Array, display: DisplayMetrics) => void;
  onStatus: (text: string) => void;
  onActivityUpdate: (id: string, label: string, status: 'pending' | 'active' | 'done' | 'error') => void;
}

/**
 * Orchestrates high-level goals delegated from the Voice Ear (`gemini-live-1`)
 * onto a stronger, pluggable vision-action brain (Gemini Vision, ChatGPT Subscription
 * via Codex app-server, or Antigravity CLI) with instant mid-action abort & steering.
 */
export class TaskPlanner {
  private readonly deps: TaskPlannerDeps;
  private readonly codex = new CodexBrainClient();
  private readonly antigravity = new AntigravityCliBrain();
  private activeAbort: AbortController | null = null;
  private runningGoal: string | null = null;
  private lastControls: import('../driver/uia-win32').UiControl[] = [];

  constructor(deps: TaskPlannerDeps) {
    this.deps = deps;
  }

  getCachedControls(): import('../driver/uia-win32').UiControl[] {
    return this.lastControls;
  }

  async listCodexModels(): Promise<{ models: string[]; error?: string }> {
    try {
      const models = await this.codex.listModels({
        executeTool: async (call, signal) => this.deps.executor.execute(call, signal),
        captureObservation: async () => {
          const cap = await this.deps.capture.captureNow();
          return { frame: cap.frame, contextText: '' };
        },
        onStatus: this.deps.onStatus
      });
      return { models };
    } catch (err) {
      return { models: [], error: err instanceof Error ? err.message : String(err) };
    }
  }

  /** Pre-warms persistent subscription servers (like Codex app-server) so first voice turn has 0ms boot delay. */
  prewarm(mode: BrainMode): void {
    if (mode !== 'chatgpt-sub') return;
    if (this.codex.isReady()) return;
    void this.codex
      .ensureConnected({
        executeTool: async (call, signal) => this.deps.executor.execute(call, signal),
        captureObservation: async () => {
          const cap = await this.deps.capture.captureNow();
          return { frame: cap.frame, contextText: '' };
        },
        onStatus: this.deps.onStatus
      })
      .then(() => {
        console.log('[TaskPlanner] Pre-warmed Codex app-server (ready for instant turns).');
      })
      .catch(() => {
        // Ignore prewarm errors; surfaced cleanly when user actually runs a task
      });
  }

  isRunning(): boolean {
    return this.activeAbort !== null && !this.activeAbort.signal.aborted;
  }

  stop(): void {
    if (this.activeAbort && !this.activeAbort.signal.aborted) {
      this.activeAbort.abort();
    }
    this.codex.interrupt();
    this.activeAbort = null;
    this.runningGoal = null;
  }

  dispose(): void {
    this.stop();
    this.codex.close();
  }

  async runTask(
    goal: string,
    mode: Exclude<BrainMode, 'direct'>,
    creds: ResolvedCredentials
  ): Promise<string> {
    // Normalize common local STT phonetic slips (e.g. "open comb" -> "open chrome")
    const normalizedGoal = normalizeVoiceCommand(goal);

    // Abort any previous in-flight task cleanly before starting or steering
    this.stop();
    const controller = new AbortController();
    this.activeAbort = controller;
    this.runningGoal = normalizedGoal;

    // Instant (<30ms) local execution for unambiguous 1-step OS commands (e.g. "Open Chrome")
    const fastCall = matchFastLocalIntent(normalizedGoal);
    if (fastCall) {
      try {
        const label =
          typeof fastCall.args.app_name === 'string'
            ? `${fastCall.name}: ${fastCall.args.app_name}`
            : typeof fastCall.args.url === 'string'
              ? `${fastCall.name}: ${fastCall.args.url}`
              : fastCall.name;
        this.deps.onActivityUpdate(fastCall.callId, label, 'active');
        const res = await this.deps.executor.execute(fastCall, controller.signal);
        this.deps.onActivityUpdate(fastCall.callId, label, res.ok ? 'done' : 'error');
        return res.message;
      } finally {
        if (this.activeAbort === controller) {
          this.activeAbort = null;
          this.runningGoal = null;
        }
      }
    }

    const callbacks = {
      executeTool: async (
        call: ToolCallRequest,
        signal: AbortSignal
      ): Promise<ToolExecutionResult> => {
        const label =
          typeof call.args.label === 'string' && call.args.label.trim()
            ? `${call.name}: ${call.args.label.trim()}`
            : typeof call.args.url === 'string'
              ? `${call.name}: ${call.args.url}`
              : typeof call.args.app_name === 'string'
                ? `${call.name}: ${call.args.app_name}`
                : call.name;
        this.deps.onActivityUpdate(call.callId, label, 'active');
        const res = await this.deps.executor.execute(call, signal);
        this.deps.onActivityUpdate(call.callId, label, res.ok ? 'done' : 'error');
        return res;
      },
      captureObservation: async (): Promise<{ frame: ScreenFrame; contextText: string }> => {
        const cap = await this.deps.capture.captureNow();
        this.deps.setReferenceState(cap.bitmap, cap.frame.display);
        const physBounds = this.toPhysicalBounds(cap.frame.display);
        const controls = snapshotActiveControls(physBounds);
        this.lastControls = controls;
        const hints = formatControlMapHints(controls, 45);
        const activeWin = getActiveWindowTitle();
        const wins = listOpenWindows(15).map((w) => {
          const mon = this.deps.capture.getMonitorNumberForRect(w.rect);
          return `[Monitor ${mon}] "${w.title}"`;
        });
        const contextText = [
          `Active window: "${activeWin || 'none'}"`,
          `Open windows: ${wins.join(', ') || 'none'}`,
          hints
        ]
          .filter(Boolean)
          .join('\n');
        return { frame: cap.frame, contextText };
      },
      onStatus: this.deps.onStatus
    };

    try {
      if (mode === 'chatgpt-sub') {
        return await this.codex.runGoal(
          normalizedGoal,
          callbacks,
          controller.signal,
          creds.codexBrainModel
        );
      }

      if (mode === 'antigravity') {
        return await this.antigravity.runGoal(normalizedGoal, callbacks, controller.signal);
      }

      if (mode === 'openai-api') {
        if (!creds.openaiApiKey) {
          throw new Error('OpenAI API key required for OpenAI API Brain.');
        }
        const model = await resolveEffectiveBrainModel('openai-api', creds.openaiBrainModel, creds);
        const oaiBrain = new OpenAICompatibleVisionBrain({
          apiKey: creds.openaiApiKey,
          baseUrl: 'https://api.openai.com/v1',
          model,
          providerLabel: 'OpenAI'
        });
        return await oaiBrain.runGoal(normalizedGoal, callbacks, controller.signal);
      }

      if (mode === 'claude-api') {
        if (!creds.anthropicApiKey) {
          throw new Error('Anthropic API key required for Claude API Brain.');
        }
        const model = await resolveEffectiveBrainModel('claude-api', creds.claudeBrainModel, creds);
        const claudeBrain = new AnthropicVisionBrain(creds.anthropicApiKey, model);
        return await claudeBrain.runGoal(normalizedGoal, callbacks, controller.signal);
      }

      if (mode === 'openrouter-api') {
        if (!creds.openRouterApiKey) {
          throw new Error('OpenRouter API key required for OpenRouter Brain.');
        }
        const model = await resolveEffectiveBrainModel('openrouter-api', creds.openRouterModel, creds);
        const orBrain = new OpenAICompatibleVisionBrain({
          apiKey: creds.openRouterApiKey,
          baseUrl: 'https://openrouter.ai/api/v1',
          model,
          providerLabel: 'OpenRouter',
          extraHeaders: {
            'HTTP-Referer': 'https://astra.local',
            'X-Title': 'Astra Live'
          }
        });
        return await orBrain.runGoal(normalizedGoal, callbacks, controller.signal);
      }

      if (mode === 'custom-api') {
        const model = await resolveEffectiveBrainModel('custom-api', creds.customModel, creds);
        const customBrain = new OpenAICompatibleVisionBrain({
          apiKey: creds.customApiKey ?? '',
          baseUrl: creds.customBaseUrl,
          model,
          providerLabel: 'Custom API'
        });
        return await customBrain.runGoal(normalizedGoal, callbacks, controller.signal);
      }

      if (!creds.geminiApiKey) {
        throw new Error('Gemini API key required for Gemini Vision Brain.');
      }
      const geminiModel = await resolveEffectiveBrainModel(
        'gemini-vision',
        creds.geminiVisionModel,
        creds
      );
      const geminiBrain = new GeminiVisionBrain(creds.geminiApiKey, geminiModel);
      return await geminiBrain.runGoal(normalizedGoal, callbacks, controller.signal);
    } finally {
      if (this.activeAbort === controller) {
        this.activeAbort = null;
        this.runningGoal = null;
      }
    }
  }

  getRunningGoal(): string | null {
    return this.runningGoal;
  }

  private toPhysicalBounds(display: DisplayMetrics) {
    const origin = screen.dipToScreenPoint({ x: display.boundsX, y: display.boundsY });
    const end = screen.dipToScreenPoint({
      x: display.boundsX + display.width,
      y: display.boundsY + display.height
    });
    return {
      x: origin.x,
      y: origin.y,
      width: Math.max(1, end.x - origin.x),
      height: Math.max(1, end.y - origin.y)
    };
  }
}
