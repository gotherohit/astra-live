import { app, dialog, ipcMain } from 'electron';
import { fetchAvailableBrainModels } from '../brain/byok-brains';
import { checkCodexLoginStatus, runCodexLogin } from '../brain/codex-brain';
import { mayStillStartEarly } from '../brain/early-start';
import { matchFastLocalIntent } from '../brain/fast-intent';
import { installedApps } from '../driver/installed-apps';
import { LiveSessionManager } from '../brain/live-session';
import { localVocabulary } from '../brain/stt-ear';
import { ScreenCaptureService } from '../capture/screen';
import {
  loadAstraCredentials,
  saveLiveConfig,
  summarizeCredentials,
  type ResolvedCredentials
} from '../config/astra-creds';
import { TakeoverMonitor, Win32Driver } from '../driver';
import { TranscriptStore } from '../sessions/transcript-store';
import { LocalWhisperManager } from '../stt/local-whisper-manager';
import { LocalWhisperWsBridge } from '../stt/local-whisper-ws-bridge';
import { IPC } from '../shared/ipc-channels';
import { scrubSecrets } from '../shared/sanitize';
import type {
  ActivityStep,
  ActivityStepStatus,
  AppSettings,
  AudioChunkPayload,
  ChatGPTAuthState,
  EndpointConfigUpdate,
  LiveStatus,
  OrbState,
  SetupKeyRequest,
  WhisperModelId
} from '../shared/types';
import { getDefaultAstraDir } from '../config/astra-creds';
import { MODEL_ID, modelList } from '../config/model-list';
import { checkLiveModel, listLiveModels, type LiveProvider } from '../brain/live-check';
import { HotkeyManager } from './hotkeys';
import { OverlayBridge } from './overlay-bridge';
import { runPhase1SmokeTest } from './smoke-test';
import { TrayManager } from './tray';
import { UpdateManager } from './updater';
import { WindowManager } from './windows';

const isSmokeTestMode = process.argv.includes('--smoke-test');
const forceWelcomeMode = process.argv.includes('--welcome');

const gotLock = isSmokeTestMode ? true : app.requestSingleInstanceLock();
if (!gotLock) {
  app.quit();
}

class AstraLiveApp {
  private readonly windows = new WindowManager();
  private readonly driver = new Win32Driver();
  private readonly capture = new ScreenCaptureService({ intervalMs: 1000 });
  private readonly hotkeys = new HotkeyManager();
  private readonly transcripts = new TranscriptStore();
  private readonly localWhisper = new LocalWhisperManager();
  private readonly whisperWsBridge = new LocalWhisperWsBridge({
    vocabulary: localVocabulary,
    localModel: () => this.localWhisper.runningModel(),
    isLocalCommand: (text) => matchFastLocalIntent(text) !== null,
    wantsEarlyWords: mayStillStartEarly
  });
  private readonly updater = new UpdateManager();
  private overlay!: OverlayBridge;
  private tray!: TrayManager;
  private takeover!: TakeoverMonitor;
  private session!: LiveSessionManager;
  private creds!: ResolvedCredentials;

  private state: OrbState = 'idle';
  private statusText = 'Ask anything…';
  private subStatusText = '';
  private currentTask = '';
  private progress: number | null = null;
  private activitySteps: ActivityStep[] = [];
  private isSpeaking = false;
  private shownListening: boolean | null | undefined;
  private shownShortcut: string | null = null;
  private chatgptAuth: ChatGPTAuthState = 'signed_out';
  private settings: AppSettings = {
    voiceRepliesEnabled: false, // Silent by default
    screenStreamEnabled: false,
    takeoverGuardEnabled: true,
    visibleInRecordings: false,
    fastModelFirst: true,
    askMode: 'balanced',
    muteWhileWorking: false,
    noisyRoom: false,
    provider: 'gemini',
    brainMode: 'gemini-vision'
  };

  init(): void {
    this.creds = loadAstraCredentials();
    this.settings.provider = this.creds.preferredProvider;
    this.settings.brainMode = this.creds.preferredBrain;

    this.settings.visibleInRecordings = this.creds.visibleInRecordings;
    this.settings.fastModelFirst = this.creds.fastModelFirst;
    this.settings.askMode = this.creds.askMode;
    this.settings.muteWhileWorking = this.creds.muteWhileWorking;
    this.settings.noisyRoom = this.creds.noisyRoom;

    this.windows.createWindows();
    this.windows.setVisibleInRecordings(this.settings.visibleInRecordings);
    this.overlay = new OverlayBridge(this.windows);
    this.overlay.isEscapePressed = () =>
      this.driver.isEscapePressed() && Date.now() - this.driver.getLastProgrammaticEscAt() > 1000;
    this.overlay.onQuestionClosed = () => this.session.questionClosed();

    this.takeover = new TakeoverMonitor({
      getCursorPos: () => this.driver.getCursorPos(),
      isEscapePressed: () => this.driver.isEscapePressed(),
      getLastProgrammaticPos: () => this.driver.getLastProgrammaticPos(),
      getLastProgrammaticActionAt: () => this.driver.getLastProgrammaticMoveAt(),
      getLastProgrammaticEscAt: () => this.driver.getLastProgrammaticEscAt()
    });

    this.session = new LiveSessionManager({
      driver: this.driver,
      capture: this.capture,
      overlay: this.overlay,
      transcripts: this.transcripts,
      whisperModel: () => this.localWhisper.runningModel(),
      onStateChange: (nextState, text, sub) => {
        // A task that is winding down must not undo Pause.
        if (this.state !== 'paused') this.setState(nextState, text, sub);
      },
      onActivityUpdate: (id, label, stepStatus) => this.upsertActivityStep(id, label, stepStatus),
      onAudioOutput: (pcm16Base64, sampleRate) => {
        this.sendToOrb(IPC.ORB_AUDIO_OUTPUT, { pcm16Base64, sampleRate });
      },
      onAudioStop: () => {
        this.sendToOrb(IPC.ORB_AUDIO_STOP);
      },
      onSpeakingChange: (speaking) => {
        if (this.isSpeaking !== speaking) {
          this.isSpeaking = speaking;
          this.broadcastStatus();
        }
      },
      onSessionClosed: (reason) => {
        this.isSpeaking = false;
        this.sendToOrb(IPC.ORB_MIC_CONTROL, { active: false, sampleRate: 16000 });
        if (this.session.isBusy()) {
          this.overlay.showCaption({ text: `Voice disconnected. The task goes on.${this.talkHint()}`, tone: 'info', ttlMs: 5000 });
          this.broadcastStatus();
        } else if (this.state !== 'paused') {
          this.setState('idle', reason ? `Disconnected (${reason})` : 'Ready');
        } else {
          this.broadcastStatus();
        }
      },
      onMuteChange: () => this.broadcastStatus()
    });
    this.session.setAskMode(this.settings.askMode);
    this.session.setMuteWhileWorking(this.settings.muteWhileWorking);
    this.session.setNoisyRoom(this.settings.noisyRoom);

    this.tray = new TrayManager({
      onToggleListen: () => {
        void this.toggleListen();
      },
      onTogglePause: () => this.togglePause(),
      onToggleScreenStream: () =>
        this.updateSettings({ screenStreamEnabled: !this.settings.screenStreamEnabled }),
      onToggleVoiceReplies: () =>
        this.updateSettings({ voiceRepliesEnabled: !this.settings.voiceRepliesEnabled }),
      onToggleVisibleInRecordings: () =>
        this.updateSettings({ visibleInRecordings: !this.settings.visibleInRecordings }),
      onOpenHistory: () => this.windows.openHistoryWindow(),
      onRunSmokeTest: () => {
        void this.runSmokeTest();
      },
      onResetOrb: () => this.windows.resetOrbPosition(),
      onQuit: () => app.quit()
    });

    this.tray.init(this.getStatus());
    this.hotkeys.register(this.creds.shortcut, () => {
      void this.toggleListen();
    });
    this.registerIpc();
    if (!isSmokeTestMode) this.reportShortcut();
    if (!isSmokeTestMode) void modelList.start(getDefaultAstraDir());

    this.capture.onStats(() => {
      this.broadcastStatus();
    });

    // Check ChatGPT subscription (Codex CLI) login status & local whisper server in the background
    void checkCodexLoginStatus().then((status) => {
      this.chatgptAuth = status;
      this.broadcastStatus();
    });
    void this.localWhisper.probe(this.creds.whisperServerUrl).then(() => {
      this.broadcastStatus();
    });
    if (!isSmokeTestMode) {
      setTimeout(() => {
        void this.updater.checkForUpdates().then((info) => {
          if (info.available) {
            this.broadcastStatus();
          }
        });
      }, 3500);
    }

    this.broadcastStatus();

    if (isSmokeTestMode) {
      const overlayWin = this.windows.getOverlayWindow();
      const triggerSmoke = async () => {
        await new Promise((r) => setTimeout(r, 450));
        const result = await this.runSmokeTest();
        console.log('ASTRA_SMOKE_RESULT:' + JSON.stringify(result));
        await new Promise((r) => setTimeout(r, 300));
        app.exit(result.success ? 0 : 1);
      };

      if (overlayWin && overlayWin.webContents.isLoading()) {
        overlayWin.webContents.once('did-finish-load', () => {
          void triggerSmoke();
        });
      } else {
        void triggerSmoke();
      }
    } else if (!this.creds.onboardingCompleted || forceWelcomeMode) {
      // First-run cosmic animated welcome & setup experience
      const orbWin = this.windows.getOrbWindow();
      orbWin?.hide();
      this.windows.openWelcomeWindow();
    } else {
      // Auto-activate live listening on launch if credentials/local Ear are ready
      const orbWin = this.windows.getOrbWindow();
      const autoStart = () => {
        if (this.hasProviderReady(this.settings.provider)) {
          void this.toggleListen();
        }
      };
      if (orbWin && orbWin.webContents.isLoading()) {
        orbWin.webContents.once('did-finish-load', () => {
          setTimeout(autoStart, 250);
        });
      } else {
        setTimeout(autoStart, 250);
      }
    }
  }

  private sendToOrb(channel: string, payload?: unknown): void {
    const orbWin = this.windows.getOrbWindow();
    if (!orbWin || orbWin.isDestroyed()) return;
    if (payload === undefined) {
      orbWin.webContents.send(channel);
    } else {
      orbWin.webContents.send(channel, payload);
    }
  }

  private registerIpc(): void {
    ipcMain.handle(IPC.ORB_GET_STATUS, () => this.getStatus());

    ipcMain.on(IPC.ORB_SET_EXPANDED, (_event, expanded: boolean) => {
      this.windows.setOrbExpanded(Boolean(expanded));
    });

    ipcMain.on(IPC.ORB_TOGGLE_LISTEN, () => {
      void this.toggleListen();
    });

    ipcMain.on(IPC.ORB_TOGGLE_PAUSE, () => {
      this.togglePause();
    });

    ipcMain.on(IPC.ORB_STOP_ACTION, () => {
      if (this.state === 'acting' || this.state === 'thinking') {
        this.session.abortCurrentAction();
        this.overlay.setAiCursor({ visible: false });
        this.setState(this.session.isConnected() ? 'listening' : 'idle', 'Stopped');
      } else if (this.session.isConnected() || this.state === 'listening') {
        this.stopListening();
      }
    });

    ipcMain.on(IPC.ORB_SEND_TEXT, (_event, text: string) => {
      void this.handleTextInstruction(text);
    });

    ipcMain.on(IPC.ORB_UPDATE_SETTINGS, (_event, partial: Partial<AppSettings>) => {
      this.updateSettings(partial);
    });

    ipcMain.handle(IPC.ORB_SAVE_API_KEY, (_event, req: SetupKeyRequest) => {
      const key = req.apiKey.trim();
      const keyPatch: Record<string, string> = {};
      const labelMap: Record<SetupKeyRequest['provider'], string> = {
        gemini: 'Gemini',
        openai: 'OpenAI',
        groq: 'Groq',
        anthropic: 'Anthropic Claude',
        openrouter: 'OpenRouter',
        custom: 'Custom API'
      };
      if (req.provider === 'gemini') keyPatch.geminiApiKey = key;
      else if (req.provider === 'openai') keyPatch.openaiApiKey = key;
      else if (req.provider === 'groq') keyPatch.groqApiKey = key;
      else if (req.provider === 'anthropic') keyPatch.anthropicApiKey = key;
      else if (req.provider === 'openrouter') keyPatch.openRouterApiKey = key;
      else if (req.provider === 'custom') keyPatch.customApiKey = key;

      saveLiveConfig(keyPatch);
      this.creds = loadAstraCredentials();
      this.broadcastStatus();
      this.overlay.showCaption({
        text: `Saved ${labelMap[req.provider]} API key`,
        tone: 'success',
        ttlMs: 2200
      });
      return this.getStatus();
    });

    ipcMain.handle(IPC.ORB_SAVE_ENDPOINT_CONFIG, (_event, update: EndpointConfigUpdate) => {
      saveLiveConfig(update);
      this.creds = loadAstraCredentials();
      this.broadcastStatus();
      this.overlay.showCaption({
        text: 'Saved model & endpoint settings',
        tone: 'success',
        ttlMs: 1800
      });
      return this.getStatus();
    });

    ipcMain.handle(IPC.ORB_FETCH_BRAIN_MODELS, async (_event, brainMode: AppSettings['brainMode']) => {
      this.creds = loadAstraCredentials();
      if (brainMode === 'chatgpt-sub') {
        return this.session.listCodexModels();
      }
      return fetchAvailableBrainModels(brainMode, this.creds);
    });

    ipcMain.handle(IPC.ORB_FETCH_LIVE_MODELS, async (_event, provider: LiveProvider) => {
      this.creds = loadAstraCredentials();
      return listLiveModels(provider, provider === 'gemini' ? this.creds.geminiApiKey : this.creds.openaiApiKey);
    });

    ipcMain.handle(IPC.ORB_CHOOSE_LIVE_MODEL, async (_event, provider: LiveProvider, typed: string) => {
      const model = String(typed).trim().replace(/^models\//, '');
      const auto = model.toLowerCase() === 'auto';
      let error: string | null = null;
      if (!auto) {
        const creds = loadAstraCredentials();
        const key = provider === 'gemini' ? creds.geminiApiKey : creds.openaiApiKey;
        error = MODEL_ID.test(model) ? await checkLiveModel(provider, key, model) : 'That is not a model name';
      }
      if (!error) {
        modelList.unmarkGone(model);
        const value = auto ? 'auto' : model;
        saveLiveConfig(provider === 'gemini' ? { geminiModel: value } : { openaiModel: value });
        this.creds = loadAstraCredentials();
        this.broadcastStatus();
      }
      return { status: this.getStatus(), ...(error ? { error } : {}) };
    });

    ipcMain.handle(IPC.ORB_DOWNLOAD_UPDATE, async () => {
      let lastAt = 0;
      const res = await this.updater.downloadAndLaunch(() => {
        const now = Date.now();
        if (now - lastAt >= 120) {
          lastAt = now;
          this.broadcastStatus();
        }
      });
      this.broadcastStatus();
      if (res.launched) {
        this.overlay.showCaption({
          text: 'Update installer launched — closing Astra Live…',
          tone: 'success',
          ttlMs: 2200
        });
        setTimeout(() => app.quit(), 900);
      } else if (res.error) {
        this.overlay.showCaption({
          text: `Update failed: ${res.error}`,
          tone: 'warning',
          ttlMs: 3600
        });
      }
    });

    ipcMain.handle(IPC.ORB_PICK_WHISPER_DIR, async () => {
      const orbWin = this.windows.getOrbWindow();
      const result = orbWin
        ? await dialog.showOpenDialog(orbWin, {
            title: 'Choose folder to download Local Whisper',
            defaultPath: this.creds.whisperInstallDir,
            properties: ['openDirectory', 'createDirectory']
          })
        : await dialog.showOpenDialog({
            title: 'Choose folder to download Local Whisper',
            defaultPath: this.creds.whisperInstallDir,
            properties: ['openDirectory', 'createDirectory']
          });

      if (!result.canceled && result.filePaths[0]) {
        saveLiveConfig({ whisperInstallDir: result.filePaths[0] });
        this.creds = loadAstraCredentials();
        this.broadcastStatus();
      }
      return this.getStatus();
    });

    ipcMain.handle(
      IPC.ORB_LOCAL_WHISPER_INSTALL,
      async (_event, model: WhisperModelId) => {
        this.creds = loadAstraCredentials();
        let lastBroadcastAt = 0;
        const st = await this.localWhisper.install(model || 'base.en', this.creds, () => {
          const now = Date.now();
          if (now - lastBroadcastAt >= 120) {
            lastBroadcastAt = now;
            this.broadcastStatus();
          }
        });
        if (st.modelPath) {
          saveLiveConfig({ whisperModelPath: st.modelPath });
          this.creds = loadAstraCredentials();
        }
        this.broadcastStatus();
        this.overlay.showCaption({
          text: st.running
            ? 'Local Whisper installed & running ✓ — click Mic to talk!'
            : `Local Whisper install: ${st.detail}`,
          tone: st.running ? 'success' : 'warning',
          ttlMs: 3600
        });
        return this.getStatus();
      }
    );

    ipcMain.handle(
      IPC.ORB_LOCAL_WHISPER_CONTROL,
      async (_event, action: 'start' | 'stop' | 'probe') => {
        this.creds = loadAstraCredentials();
        if (action === 'start') {
          const st = await this.localWhisper.start(this.creds);
          this.overlay.showCaption({
            text: st.running
              ? 'Local Whisper server started ✓'
              : `Local Whisper: ${st.detail}`,
            tone: st.running ? 'success' : 'warning',
            ttlMs: 3200
          });
        } else if (action === 'stop') {
          this.whisperWsBridge.stop();
          this.localWhisper.stop();
          this.overlay.showCaption({
            text: 'Local Whisper server stopped',
            tone: 'info',
            ttlMs: 2000
          });
        } else {
          await this.localWhisper.probe(this.creds.whisperServerUrl);
        }
        this.broadcastStatus();
        return this.getStatus();
      }
    );

    ipcMain.handle(IPC.ORB_CHATGPT_SIGNIN, async () => {
      this.chatgptAuth = 'signing_in';
      this.broadcastStatus();
      this.overlay.showCaption({
        text: 'Finish signing in to ChatGPT in your browser…',
        tone: 'info',
        ttlMs: 4000
      });
      const result = await runCodexLogin();
      this.chatgptAuth = result;
      if (result === 'signed_in') {
        this.updateSettings({ brainMode: 'chatgpt-sub' });
        this.overlay.showCaption({
          text: 'Signed in with ChatGPT — Brain switched to ChatGPT Sub ✓',
          tone: 'success',
          ttlMs: 2800
        });
      } else if (result === 'missing') {
        this.overlay.showCaption({
          text: 'Install Codex CLI first: npm i -g @openai/codex',
          tone: 'warning',
          ttlMs: 4200
        });
      } else {
        this.overlay.showCaption({
          text: 'ChatGPT sign-in was not completed',
          tone: 'warning',
          ttlMs: 2800
        });
      }
      this.broadcastStatus();
      return this.getStatus();
    });

    ipcMain.on(IPC.ORB_STOP_SPEAKING, () => {
      this.session.stopSpeaking();
    });

    ipcMain.on(IPC.ORB_AUDIO_INPUT, (_event, payload: AudioChunkPayload) => {
      if (payload?.pcm16Base64 && this.state !== 'paused') {
        this.session.sendAudioChunk(payload.pcm16Base64);
      }
    });

    ipcMain.on(IPC.ORB_MIC_PROBLEM, (_event, reason: string) => {
      // "Listening" would be a lie without a microphone.
      this.session.stop();
      this.setState('idle', 'No microphone');
      this.overlay.showCaption({ text: String(reason).slice(0, 160), tone: 'warning', ttlMs: 6000 });
    });

    ipcMain.handle(IPC.ORB_RUN_SMOKE_TEST, () => this.runSmokeTest());

    ipcMain.on(IPC.ORB_OPEN_HISTORY, () => {
      this.windows.openHistoryWindow();
    });

    ipcMain.on(IPC.WELCOME_COMPLETE, () => {
      saveLiveConfig({ onboardingCompleted: true });
      this.creds = loadAstraCredentials();
      this.windows.closeWelcomeWindow();
      this.showCapsule();
      if (this.hasProviderReady(this.settings.provider) && this.settings.provider !== 'whisper-local' && this.settings.provider !== 'whisper-ws') {
        void this.toggleListen();
      }
    });

    ipcMain.handle(IPC.HISTORY_LIST, () => this.transcripts.listSessions());
    ipcMain.handle(IPC.HISTORY_READ, (_event, id: string) => this.transcripts.readSession(id));
    ipcMain.handle(IPC.HISTORY_DELETE, (_event, id: string) => this.transcripts.deleteSession(id));

    ipcMain.on(IPC.ORB_CLOSE_APP, () => {
      app.quit();
    });

    ipcMain.on(IPC.ORB_PRESSING_SHORTCUT, (_event, pressing: boolean) => this.hotkeys.pause(Boolean(pressing)));

    ipcMain.handle(IPC.ORB_SET_SHORTCUT, (_event, keys: string) => {
      const error = this.hotkeys.change(String(keys));
      if (!error) saveLiveConfig({ shortcut: String(keys) });
      this.creds = loadAstraCredentials();
      this.broadcastStatus();
      return { status: this.getStatus(), ...(error ? { error } : {}) };
    });

    ipcMain.on(IPC.ORB_DRAG_MOVE, (_event, delta: { dx: number; dy: number }) => {
      if (typeof delta?.dx === 'number' && typeof delta?.dy === 'number') {
        this.windows.moveOrbBy(delta.dx, delta.dy);
      }
    });
  }

  private reportShortcut(): void {
    const { shortcut } = this.hotkeys;
    const wanted = this.creds.shortcut;
    if (shortcut === wanted) return;
    const text = shortcut
      ? `Another program uses ${wanted}. Press ${shortcut} to talk to Astra Live.`
      : 'Other programs use the voice shortcuts. Click the microphone to talk to Astra Live.';
    console.log(`[Shortcut] ${text}`);
    // After the messages of connecting.
    setTimeout(() => this.overlay.showCaption({ text, tone: 'info', ttlMs: 8000 }), 6000);
  }

  getStatus(): LiveStatus {
    return {
      state: this.state,
      statusText: this.statusText,
      subStatusText: this.subStatusText,
      currentTask: this.currentTask,
      progress: this.progress,
      activitySteps: this.activitySteps.slice(-12),
      isSpeaking: this.isSpeaking,
      sessionConnected: this.session?.isConnected() ?? false,
      micMuted: this.session?.isMuted() ?? false,
      chatgptAuth: this.chatgptAuth,
      localWhisper: this.localWhisper.getStatus(this.creds),
      updateInfo: this.updater.getInfo(),
      providerConfig: summarizeCredentials(this.creds),
      settings: { ...this.settings },
      captureStats: this.capture.getStats(),
      shortcut: this.hotkeys.shortcut
    };
  }

  private upsertActivityStep(id: string, label: string, status: ActivityStepStatus): void {
    const existing = this.activitySteps.find((s) => s.id === id);
    if (existing) {
      existing.label = label;
      existing.status = status;
      existing.timestamp = Date.now();
    } else {
      this.activitySteps.push({ id, label, status, timestamp: Date.now() });
    }
    const total = this.activitySteps.length;
    const completed = this.activitySteps.filter((s) => s.status === 'done').length;
    this.progress = total > 0 ? Math.round((completed / total) * 100) : null;
    this.subStatusText = `${completed} of ${total} step${total === 1 ? '' : 's'} completed`;
    this.broadcastStatus();
  }

  private async handleTextInstruction(rawText: string): Promise<void> {
    const text = rawText.trim();
    if (!text) return;
    this.currentTask = text;
    if (this.state === 'paused') this.setState(this.session.isConnected() ? 'listening' : 'idle', 'Ready');
    this.creds = loadAstraCredentials();

    // In Smart Brain mode (Gemini Vision / ChatGPT Sub / Antigravity), typed commands
    // run directly on the Brain without needing a live voice WebSocket!
    if (this.settings.brainMode !== 'direct') {
      await this.session.runTextInstruction(text, this.settings.brainMode, this.creds);
      return;
    }

    if (!this.session.isConnected()) {
      await this.toggleListen();
    }
    if (this.session.isConnected()) {
      await this.session.runTextInstruction(text, 'direct', this.creds);
    }
  }

  private setState(next: OrbState, statusText: string, subStatusText?: string): void {
    this.state = next;
    this.statusText = statusText;
    if (subStatusText !== undefined) {
      this.subStatusText = subStatusText;
    }

    if (next === 'acting' || next === 'thinking' || next === 'waiting_approval') {
      this.windows.setCapsuleMode('acting');
    } else if (next === 'listening') {
      this.windows.setCapsuleMode('listening');
    } else {
      this.windows.setCapsuleMode('idle');
    }

    if (next === 'acting' && this.settings.takeoverGuardEnabled) {
      this.takeover.arm((reason) => {
        this.handleHumanTakeover(reason);
      });
    } else {
      this.takeover.disarm();
    }

    this.broadcastStatus();
  }

  private handleHumanTakeover(reason: 'escape' | 'mouse'): void {
    this.transcripts.appendEntry({
      role: 'system',
      text: `Human takeover triggered (${reason})`
    });
    this.session.abortCurrentAction();
    // Nothing moves until the user asks for something, but they can ask by voice.
    const listening = this.session.isConnected();
    this.setState(listening ? 'listening' : 'paused', 'You have control');
    const why = reason === 'escape' ? 'Esc pressed' : 'mouse moved';
    const next = this.session.isMuted() ? `Listening is off.${this.talkHint()}` : 'Say what to do next.';
    this.overlay.showCaption({
      text: listening
        ? `Stopped (${why}) — you have control. ${next}`
        : `Paused (${why}) — you have control`,
      tone: 'paused',
      ttlMs: 3200
    });
  }

  private hasProviderReady(provider: AppSettings['provider']): boolean {
    if (provider === 'whisper-local' || provider === 'whisper-ws') return true;
    if (provider === 'gemini') return Boolean(this.creds.geminiApiKey);
    if (provider === 'groq-stt') return Boolean(this.creds.groqApiKey);
    return Boolean(this.creds.openaiApiKey);
  }

  private talkHint(): string {
    return this.hotkeys.shortcut ? ` Press ${this.hotkeys.shortcut} to talk.` : '';
  }

  private stopListening(): void {
    this.session.stop();
    this.sendToOrb(IPC.ORB_MIC_CONTROL, { active: false, sampleRate: 16000 });
    this.setState('idle', 'Ready');
    this.overlay.showCaption({ text: 'Listening off', tone: 'info', ttlMs: 1800 });
  }

  /** Switches listening on and off. A task that is running is never stopped by it. */
  private async toggleListen(): Promise<void> {
    const connected = this.session.isConnected();
    if (connected && (this.session.isMuted() || this.session.isBusy())) {
      const off = !this.session.isMuted();
      this.session.setMuted(off);
      this.overlay.showCaption({
        text: off ? `Listening off — the task goes on.${this.talkHint()}` : 'Listening on — go ahead',
        tone: off ? 'paused' : 'success',
        ttlMs: off ? 3600 : 1800
      });
      return;
    }
    const busy = this.session.isBusy();
    if (connected || (this.state === 'listening' && !busy)) {
      this.stopListening();
      return;
    }

    // Refresh creds from ~/.astra/ before connecting
    this.creds = loadAstraCredentials();
    const provider = this.settings.provider;
    const isSttEar =
      provider === 'whisper-local' ||
      provider === 'whisper-ws' ||
      provider === 'groq-stt' ||
      provider === 'openai-stt';

    if (!this.hasProviderReady(provider)) {
      this.windows.setOrbExpanded(true);
      this.broadcastStatus();
      const label =
        provider === 'gemini' ? 'Gemini' : provider === 'groq-stt' ? 'Groq' : 'OpenAI';
      this.overlay.showCaption({
        text: `Add a ${label} API key in the Astra Live drawer to connect`,
        tone: 'warning',
        ttlMs: 3200
      });
      return;
    }

    // Auto-start local whisper-server.exe (and built-in Streaming WS bridge for whisper-ws)
    // on Mic click if installed; if not installed, prompt cleanly in Settings before downloading.
    if (provider === 'whisper-local' || provider === 'whisper-ws') {
      const alive = await this.localWhisper.probe(this.creds.whisperServerUrl);
      if (!alive) {
        const lw = this.localWhisper.getStatus(this.creds);
        if (!lw.installed) {
          this.windows.setOrbExpanded(true);
          this.broadcastStatus();
          this.overlay.showCaption({
            text: 'Local Whisper needs a one-time download — review specs & click Download in Settings',
            tone: 'info',
            ttlMs: 4200
          });
          return;
        }
        if (!busy) this.setState('listening', 'Starting Local Whisper…');
        const started = await this.localWhisper.start(this.creds);
        this.broadcastStatus();
        if (!started.running) {
          if (!this.session.isBusy()) this.setState('idle', 'Local Whisper failed');
          this.overlay.showCaption({
            text: `Could not start Local Whisper: ${started.detail}`,
            tone: 'warning',
            ttlMs: 4200
          });
          return;
        }
      }

      if (provider === 'whisper-ws') {
        await this.whisperWsBridge.ensureStarted(
          this.creds.whisperWsUrl,
          this.creds.whisperServerUrl
        );
      }
    }

    // Only auto-start continuous 1 fps screen stream for Direct Realtime WebSocket mode;
    // STT Ear + Smart Brain captures crisp on-demand screenshots per step.
    if (!isSttEar && this.settings.brainMode === 'direct' && !this.settings.screenStreamEnabled) {
      this.updateSettings({ screenStreamEnabled: true });
    }

    try {
      await this.session.start(
        provider,
        this.creds,
        this.settings.voiceRepliesEnabled,
        this.settings.brainMode
      );
      this.sendToOrb(IPC.ORB_MIC_CONTROL, {
        active: true,
        sampleRate: this.session.getInputSampleRate()
      });
    } catch (err) {
      const msg = scrubSecrets(err instanceof Error ? err.message : String(err));
      console.error('[AstraLive] Connect failed:', msg);
      this.sendToOrb(IPC.ORB_MIC_CONTROL, { active: false, sampleRate: 16000 });
      if (this.settings.screenStreamEnabled) {
        this.updateSettings({ screenStreamEnabled: false });
      }
      if (!this.session.isBusy()) this.setState('idle', `Error: ${msg.slice(0, 64)}`);
      this.overlay.showCaption({
        text: `Could not connect: ${msg}`,
        tone: 'warning',
        ttlMs: 4500
      });
    }
  }

  private togglePause(): void {
    if (this.state === 'paused') {
      const nextState: OrbState = this.session.isConnected() ? 'listening' : 'idle';
      this.setState(nextState, nextState === 'listening' ? 'Listening…' : 'Ready');
      this.overlay.showCaption({ text: 'Resumed', tone: 'info', ttlMs: 1600 });
    } else {
      this.session.abortCurrentAction();
      this.setState('paused', 'Paused — you have control');
      this.overlay.showCaption({
        text: 'Paused — you have control',
        tone: 'paused',
        ttlMs: 2500
      });
    }
  }

  private updateSettings(partial: Partial<AppSettings>): void {
    const prevStream = this.settings.screenStreamEnabled;
    const prevVoice = this.settings.voiceRepliesEnabled;
    const prevProvider = this.settings.provider;
    const prevBrain = this.settings.brainMode;
    this.settings = { ...this.settings, ...partial };

    // 1 fps background screen streaming only applies to Direct Live WebSocket mode.
    // Smart Brains capture fresh screenshots on demand per step.
    const supportsContinuousStream =
      this.settings.brainMode === 'direct' &&
      (this.settings.provider === 'gemini' || this.settings.provider === 'openai');
    if (!supportsContinuousStream && this.settings.screenStreamEnabled) {
      this.settings.screenStreamEnabled = false;
    }

    if (this.settings.screenStreamEnabled !== prevStream) {
      if (this.settings.screenStreamEnabled) {
        this.capture.start();
      } else {
        this.capture.stop();
      }
    }

    if (partial.fastModelFirst !== undefined) {
      saveLiveConfig({ fastModelFirst: this.settings.fastModelFirst });
      this.creds = loadAstraCredentials();
      this.session?.setBrainMode(this.settings.brainMode, this.creds);
    }

    if (partial.askMode !== undefined) {
      saveLiveConfig({ askMode: this.settings.askMode });
      this.session?.setAskMode(this.settings.askMode);
    }

    if (partial.muteWhileWorking !== undefined) {
      saveLiveConfig({ muteWhileWorking: this.settings.muteWhileWorking });
      this.session?.setMuteWhileWorking(this.settings.muteWhileWorking);
    }

    if (partial.noisyRoom !== undefined) {
      saveLiveConfig({ noisyRoom: this.settings.noisyRoom });
      this.session?.setNoisyRoom(this.settings.noisyRoom);
    }

    if (partial.visibleInRecordings !== undefined) {
      this.windows.setVisibleInRecordings(this.settings.visibleInRecordings);
      saveLiveConfig({ visibleInRecordings: this.settings.visibleInRecordings });
    }

    if (this.settings.voiceRepliesEnabled !== prevVoice) {
      this.session?.setVoiceRepliesEnabled(this.settings.voiceRepliesEnabled);
    }

    if (this.settings.provider !== prevProvider) {
      saveLiveConfig({ preferredProvider: this.settings.provider });
      this.creds = loadAstraCredentials();
      if (this.session.isConnected()) {
        this.session.stop();
        this.sendToOrb(IPC.ORB_MIC_CONTROL, { active: false, sampleRate: 16000 });
        this.setState('idle', 'Ear switched — click mic');
      }
    }

    if (this.settings.brainMode !== prevBrain) {
      saveLiveConfig({ preferredBrain: this.settings.brainMode });
      this.creds = loadAstraCredentials();
      this.session?.setBrainMode(this.settings.brainMode, this.creds);
    }

    this.broadcastStatus();
  }

  private async runSmokeTest() {
    const prevGuard = this.settings.takeoverGuardEnabled;
    this.settings.takeoverGuardEnabled = false;
    try {
      return await runPhase1SmokeTest({
        driver: this.driver,
        capture: this.capture,
        overlay: this.overlay,
        onStateChange: (acting, text) => {
          this.setState(acting ? 'acting' : 'idle', text);
        }
      });
    } finally {
      this.settings.takeoverGuardEnabled = prevGuard;
      this.broadcastStatus();
    }
  }

  private broadcastStatus(): void {
    const status = this.getStatus();
    this.tray?.update(status);
    this.sendToOrb(IPC.ORB_STATUS_CHANGED, status);
    const listening = status.sessionConnected ? !status.micMuted : null;
    if (this.overlay && (listening !== this.shownListening || status.shortcut !== this.shownShortcut)) {
      this.shownListening = listening;
      this.shownShortcut = status.shortcut;
      this.overlay.setListening({ listening, shortcut: status.shortcut });
    }
    const welcomeWin = this.windows.getWelcomeWindow();
    if (welcomeWin && !welcomeWin.isDestroyed()) {
      welcomeWin.webContents.send(IPC.ORB_STATUS_CHANGED, status);
    }
  }

  showCapsule(): void {
    const win = this.windows.getOrbWindow();
    if (win && !win.isDestroyed()) {
      win.show();
      win.focus();
    }
  }

  cleanup(): void {
    this.session?.dispose();
    this.whisperWsBridge.stop();
    this.localWhisper.stop();
    this.takeover?.disarm();
    this.capture.stop();
    this.capture.sleep();
    this.hotkeys.unregisterAll();
    modelList.stop();
    this.tray?.destroy();
    this.windows.closeAll();
  }
}

const astraApp = new AstraLiveApp();

if (gotLock) {
  app.whenReady().then(() => {
    void installedApps.warm();
    astraApp.init();
  });

  app.on('second-instance', () => {
    astraApp.showCapsule();
  });

  app.on('window-all-closed', () => {
    // Keep alive in tray unless explicitly quit
  });

  app.on('before-quit', () => {
    astraApp.cleanup();
  });
}
