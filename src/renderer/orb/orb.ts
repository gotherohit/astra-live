import type { AstraOrbAPI } from '../../preload/orb';
import type {
  AskMode,
  BrainMode,
  EndpointConfigUpdate,
  KeyProvider,
  LiveStatus,
  RealtimeProvider,
  WhisperModelId
} from '../../shared/types';
import { DEFAULT_SHORTCUT, shortcutFromKeys, shortcutProblem } from '../../shared/shortcut';
import { MicCaptureController, PcmAudioPlayer } from './audio';

declare global {
  interface Window {
    astraOrb: AstraOrbAPI;
  }
}

const panel = document.getElementById('panel') as HTMLElement;
const panelDragHandle = document.getElementById('panel-drag-handle') as HTMLElement;
const capsule = document.getElementById('capsule') as HTMLElement;
const dragHandle = document.getElementById('drag-handle') as HTMLButtonElement;
const sparkGlyph = document.getElementById('spark-glyph') as HTMLElement;

const idleView = document.getElementById('capsule-idle-view') as HTMLFormElement;
const capsuleInput = document.getElementById('capsule-input') as HTMLInputElement;
const listenView = document.getElementById('capsule-listen-view') as HTMLElement;
const waveformEl = document.getElementById('waveform') as HTMLElement;
const listenLabel = document.getElementById('listen-label') as HTMLElement;
const actingView = document.getElementById('capsule-acting-view') as HTMLElement;
const actingTitle = document.getElementById('acting-title') as HTMLElement;
const actingSub = document.getElementById('acting-sub') as HTMLElement;
const progressFill = document.getElementById('progress-fill') as HTMLElement;

const btnMic = document.getElementById('btn-mic') as HTMLButtonElement;
const btnPause = document.getElementById('btn-pause') as HTMLButtonElement;
const btnStop = document.getElementById('btn-stop') as HTMLButtonElement;
const btnExpand = document.getElementById('btn-expand') as HTMLButtonElement;

const stateChip = document.getElementById('state-chip') as HTMLElement;
const tabActivity = document.getElementById('tab-activity') as HTMLButtonElement;
const tabSettings = document.getElementById('tab-settings') as HTMLButtonElement;
const viewActivity = document.getElementById('view-activity') as HTMLElement;
const viewSettings = document.getElementById('view-settings') as HTMLElement;

const chipEar = document.getElementById('chip-ear') as HTMLButtonElement;
const chipEarText = document.getElementById('chip-ear-text') as HTMLElement;
const chipBrain = document.getElementById('chip-brain') as HTMLButtonElement;
const chipBrainText = document.getElementById('chip-brain-text') as HTMLElement;
const btnUpdatePill = document.getElementById('btn-update-pill') as HTMLButtonElement;
const updatePillText = document.getElementById('update-pill-text') as HTMLElement;

const taskTitle = document.getElementById('task-title') as HTMLElement;
const activityList = document.getElementById('activity-list') as HTMLElement;

const providerSelect = document.getElementById('provider-select') as HTMLSelectElement;
const btnEarKey = document.getElementById('btn-ear-key') as HTMLButtonElement;
const whisperBox = document.getElementById('whisper-box') as HTMLElement;
const whisperDot = document.getElementById('whisper-dot') as HTMLElement;
const whisperDetail = document.getElementById('whisper-detail') as HTMLElement;
const btnWhisperModels = document.getElementById('btn-whisper-models') as HTMLButtonElement;
const btnWhisperToggle = document.getElementById('btn-whisper-toggle') as HTMLButtonElement;
const btnWhisperProbe = document.getElementById('btn-whisper-probe') as HTMLButtonElement;
const whisperInstallCard = document.getElementById('whisper-install-card') as HTMLElement;
const whisperPcSpec = document.getElementById('whisper-pc-spec') as HTMLElement;
const whisperCompatPill = document.getElementById('whisper-compat-pill') as HTMLElement;
const whisperReqSpec = document.getElementById('whisper-req-spec') as HTMLElement;
const whisperDirSpec = document.getElementById('whisper-dir-spec') as HTMLElement;
const btnWhisperBrowse = document.getElementById('btn-whisper-browse') as HTMLButtonElement;
const whisperModelSelect = document.getElementById('whisper-model-select') as HTMLSelectElement;
const btnWhisperInstall = document.getElementById('btn-whisper-install') as HTMLButtonElement;
const whisperProgressWrap = document.getElementById('whisper-progress-wrap') as HTMLElement;
const whisperProgressFill = document.getElementById('whisper-progress-fill') as HTMLElement;
const whisperProgressPct = document.getElementById('whisper-progress-pct') as HTMLElement;
const whisperUrlInput = document.getElementById('whisper-url-input') as HTMLInputElement;
const btnWhisperUrlSave = document.getElementById('btn-whisper-url-save') as HTMLButtonElement;

const brainSelect = document.getElementById('brain-select') as HTMLSelectElement;
const btnChatGPTSignIn = document.getElementById('btn-chatgpt-signin') as HTMLButtonElement;
const btnBrainKey = document.getElementById('btn-brain-key') as HTMLButtonElement;
const brainModelBox = document.getElementById('brain-model-box') as HTMLElement;
const customUrlRow = document.getElementById('custom-url-row') as HTMLElement;
const brainBaseUrlInput = document.getElementById('brain-baseurl-input') as HTMLInputElement;
const fetchedModelsRow = document.getElementById('fetched-models-row') as HTMLElement;
const brainModelSelect = document.getElementById('brain-model-select') as HTMLSelectElement;
const btnBrainModelRefresh = document.getElementById('btn-brain-model-refresh') as HTMLButtonElement;
const customModelRow = document.getElementById('custom-model-row') as HTMLElement;
const brainModelInput = document.getElementById('brain-model-input') as HTMLInputElement;
const btnBrainModelFetch = document.getElementById('btn-brain-model-fetch') as HTMLButtonElement;
const btnBrainModelSave = document.getElementById('btn-brain-model-save') as HTMLButtonElement;

const keyPanel = document.getElementById('key-panel') as HTMLElement;
const keyPanelTitle = document.getElementById('key-panel-title') as HTMLElement;
const keyInput = document.getElementById('key-input') as HTMLInputElement;
const btnKeyCancel = document.getElementById('btn-key-cancel') as HTMLButtonElement;
const btnKeySave = document.getElementById('btn-key-save') as HTMLButtonElement;

const toggleVoice = document.getElementById('toggle-voice') as HTMLInputElement;
const ASK_HINTS: Record<AskMode, string> = {
  careful: 'Asks before every delete, even a few letters, and before sending or closing.',
  balanced: 'Asks before deleting files or emails, sending and closing. Edits that Ctrl+Z reverses just happen.',
  handsfree: 'Asks once per task before deleting or closing. Sends without asking if you told it to. Always asks for payments, passwords and system changes.'
};
const askSelect = document.getElementById('ask-select') as HTMLSelectElement;
const askHint = document.getElementById('ask-hint') as HTMLDivElement;
const toggleFast = document.getElementById('toggle-fast') as HTMLInputElement;
const toggleScreen = document.getElementById('toggle-screen') as HTMLInputElement;
const captureMeta = document.getElementById('capture-meta') as HTMLElement;
const btnStopSpeaking = document.getElementById('btn-stop-speaking') as HTMLButtonElement;
const btnHistory = document.getElementById('btn-history') as HTMLButtonElement;
const btnMinimize = document.getElementById('btn-minimize') as HTMLButtonElement;
const btnClose = document.getElementById('btn-close') as HTMLButtonElement;
const btnSmoke = document.getElementById('btn-smoke') as HTMLButtonElement;
const panelForm = document.getElementById('panel-form') as HTMLFormElement;
const panelInput = document.getElementById('panel-input') as HTMLInputElement;
const btnPanelMic = document.getElementById('btn-panel-mic') as HTMLButtonElement;

const micBadge = document.getElementById('mic-badge') as HTMLElement;
const micOffPill = document.getElementById('mic-off-pill') as HTMLElement;
const toggleMuteWorking = document.getElementById('toggle-mute-working') as HTMLInputElement;
const toggleNoisy = document.getElementById('toggle-noisy') as HTMLInputElement;
const btnShortcut = document.getElementById('btn-shortcut') as HTMLButtonElement;
const btnShortcutReset = document.getElementById('btn-shortcut-reset') as HTMLButtonElement;
const shortcutHint = document.getElementById('shortcut-hint') as HTMLElement;

const mic = new MicCaptureController();
const player = new PcmAudioPlayer();
const waveBars = Array.from(waveformEl.querySelectorAll('span'));

let expanded = false;
let activeTab: 'activity' | 'settings' = 'activity';
let pendingKeyTarget: KeyProvider = 'groq';
let currentStatus: LiveStatus | null = null;
let liveAudioLevel = 0;
let waveRaf: number | null = null;

const EAR_SHORT_LABELS: Record<RealtimeProvider, string> = {
  'groq-stt': 'Groq STT',
  'whisper-local': 'Local Whisper',
  'whisper-ws': 'Whisper WS',
  gemini: 'Gemini Live',
  'openai-stt': 'OpenAI STT',
  openai: 'OpenAI Realtime'
};

const BRAIN_SHORT_LABELS: Record<BrainMode, string> = {
  'chatgpt-sub': 'ChatGPT Sub',
  'claude-api': 'Claude API',
  'openai-api': 'OpenAI API',
  'openrouter-api': 'OpenRouter',
  'gemini-vision': 'Gemini Vision',
  'custom-api': 'Custom API',
  antigravity: 'Antigravity',
  direct: 'Direct Live'
};

const KEY_LABELS: Record<KeyProvider, string> = {
  gemini: 'Gemini API Key (AIza...)',
  openai: 'OpenAI API Key (sk-...)',
  groq: 'Groq API Key (gsk_...)',
  anthropic: 'Anthropic Claude API Key (sk-ant-...)',
  openrouter: 'OpenRouter API Key (sk-or-...)',
  custom: 'Custom Endpoint API Key (optional for Ollama)'
};

function formatKeySource(source: string): string {
  if (source === 'astra-cred' || source === 'astra-secure' || source === 'astra-config') return '~/.astra ✓';
  if (source === 'env') return 'env ✓';
  if (source === 'live-config') return 'saved ✓';
  return 'Add key';
}

function getKeyProviderForEar(ear: RealtimeProvider): KeyProvider | null {
  if (ear === 'whisper-local' || ear === 'whisper-ws') return null;
  if (ear === 'gemini') return 'gemini';
  if (ear === 'groq-stt') return 'groq';
  return 'openai';
}

function getKeyProviderForBrain(brain: BrainMode): KeyProvider | null {
  if (brain === 'chatgpt-sub' || brain === 'antigravity' || brain === 'direct') return null;
  if (brain === 'claude-api') return 'anthropic';
  if (brain === 'openai-api') return 'openai';
  if (brain === 'openrouter-api') return 'openrouter';
  if (brain === 'custom-api') return 'custom';
  return 'gemini';
}

function setActiveTab(tab: 'activity' | 'settings'): void {
  activeTab = tab;
  tabActivity.classList.toggle('active', tab === 'activity');
  tabSettings.classList.toggle('active', tab === 'settings');
  tabActivity.setAttribute('aria-selected', String(tab === 'activity'));
  tabSettings.setAttribute('aria-selected', String(tab === 'settings'));
  viewActivity.classList.toggle('hidden', tab !== 'activity');
  viewSettings.classList.toggle('hidden', tab !== 'settings');
}

function setExpandedState(next: boolean): void {
  expanded = next;
  panel.classList.toggle('hidden', !expanded);
  btnExpand.classList.toggle('active', expanded);
  btnExpand.setAttribute('aria-expanded', String(expanded));
  window.astraOrb.setExpanded(expanded);
}

function openKeyEditor(target: KeyProvider): void {
  pendingKeyTarget = target;
  keyPanelTitle.textContent = KEY_LABELS[target];
  keyInput.value = '';
  keyPanel.classList.remove('hidden');
  keyInput.focus();
}

function startWaveformLoop(): void {
  if (waveRaf !== null) return;
  const tick = (t: number) => {
    const level = Math.max(0.12, liveAudioLevel);
    waveBars.forEach((bar, idx) => {
      const wave = Math.sin(t * 0.009 + idx * 0.65) * 0.5 + 0.5;
      const centerWeight = 1 - Math.abs(idx - (waveBars.length - 1) / 2) / (waveBars.length / 2);
      const h = Math.round(4 + (wave * 0.65 + 0.35) * level * (10 + centerWeight * 12));
      bar.style.height = `${Math.max(4, Math.min(22, h))}px`;
    });
    liveAudioLevel *= 0.9;
    waveRaf = window.requestAnimationFrame(tick);
  };
  waveRaf = window.requestAnimationFrame(tick);
}

function stopWaveformLoop(): void {
  if (waveRaf !== null) {
    window.cancelAnimationFrame(waveRaf);
    waveRaf = null;
  }
}

function renderActivity(status: LiveStatus): void {
  chipEarText.textContent = EAR_SHORT_LABELS[status.settings.provider] ?? status.settings.provider;
  chipBrainText.textContent = BRAIN_SHORT_LABELS[status.settings.brainMode] ?? status.settings.brainMode;

  const upd = status.updateInfo;
  btnUpdatePill.classList.toggle('hidden', !upd?.available);
  if (upd?.available) {
    btnUpdatePill.disabled = upd.downloading;
    updatePillText.textContent = upd.downloading
      ? `Downloading ${upd.progress ?? 0}%…`
      : `Update v${upd.latestVersion} ↓`;
  }

  taskTitle.textContent =
    status.currentTask || status.statusText || 'Ready — speak or type an instruction below.';

  activityList.innerHTML = '';
  if (status.activitySteps.length === 0) {
    const empty = document.createElement('div');
    empty.className = 'activity-row';
    empty.innerHTML = '<span class="activity-icon">○</span><span>Waiting for your command…</span>';
    activityList.appendChild(empty);
    return;
  }

  for (const step of status.activitySteps) {
    const row = document.createElement('div');
    row.className = `activity-row ${step.status}`;
    const glyph =
      step.status === 'done'
        ? '✓'
        : step.status === 'active'
          ? '◉'
          : step.status === 'error'
            ? '✕'
            : '○';
    const iconEl = document.createElement('span');
    iconEl.className = 'activity-icon';
    iconEl.textContent = glyph;

    const textEl = document.createElement('span');
    textEl.textContent = step.label;
    row.append(iconEl, textEl);
    activityList.appendChild(row);
  }
}

function getKeyBadgeState(
  status: LiveStatus,
  kp: KeyProvider
): { hasKey: boolean; source: string } {
  const cfg = status.providerConfig;
  switch (kp) {
    case 'gemini':
      return { hasKey: cfg.hasGeminiKey, source: cfg.geminiSource };
    case 'openai':
      return { hasKey: cfg.hasOpenaiKey, source: cfg.openaiSource };
    case 'groq':
      return { hasKey: cfg.hasGroqKey, source: cfg.groqSource };
    case 'anthropic':
      return { hasKey: cfg.hasAnthropicKey, source: cfg.anthropicSource };
    case 'openrouter':
      return { hasKey: cfg.hasOpenRouterKey, source: cfg.openRouterSource };
    case 'custom':
      return { hasKey: cfg.hasCustomKey, source: cfg.customSource };
  }
}

const WHISPER_MODEL_REQS: Record<WhisperModelId, string> = {
  'tiny.en': '~100 MB disk · ~300 MB RAM · Win x64',
  'base.en': '~180 MB disk · ~500 MB RAM · Win x64',
  'small.en': '~500 MB disk · ~1.2 GB RAM · Win x64',
  'large-v3-turbo-q5_0': '~620 MB disk · ~1.1 GB RAM · Win x64'
};

const liveModelBox = document.getElementById('live-model-box') as HTMLElement;
const liveModelSelect = document.getElementById('live-model-select') as HTMLSelectElement;
const liveModelType = document.getElementById('live-model-type') as HTMLElement;
const liveModelInput = document.getElementById('live-model-input') as HTMLInputElement;
const liveModelHint = document.getElementById('live-model-hint') as HTMLElement;
const btnLiveModelUse = document.getElementById('btn-live-model-use') as HTMLButtonElement;
const TYPE_A_NAME = '__type__';
type LiveEar = 'gemini' | 'openai';
const liveModels: Partial<Record<LiveEar, string[]>> = {};
let liveEar: LiveEar | null = null;
let liveChosen = 'auto';
let liveBusy = false;

function sayLiveModel(text: string, problem = false): void {
  liveModelHint.textContent = text;
  liveModelHint.classList.toggle('problem', problem);
}

function describeLiveChoice(): void {
  sayLiveModel(
    liveChosen === 'auto'
      ? 'Auto uses a model we have tested, and changes it if it is retired.'
      : `Astra Live uses ${liveChosen}. Choose Auto if you notice problems.`
  );
}

function fillLiveModels(): void {
  const names = [...new Set([...(liveChosen === 'auto' ? [] : [liveChosen]), ...((liveEar && liveModels[liveEar]) ?? [])])];
  liveModelSelect.replaceChildren(
    new Option('Auto (recommended)', 'auto'),
    ...names.map((m) => new Option(m, m)),
    new Option('Type a name…', TYPE_A_NAME)
  );
  liveModelSelect.value = liveChosen;
}

function renderLiveModel(status: LiveStatus): void {
  const ear = status.settings.provider;
  const cfg = status.providerConfig;
  const isLive = (ear === 'gemini' && cfg.hasGeminiKey) || (ear === 'openai' && cfg.hasOpenaiKey);
  liveModelBox.classList.toggle('hidden', !isLive);
  if (!isLive) {
    liveEar = null;
    return;
  }
  const chosen = ear === 'gemini' ? cfg.geminiLiveModel : cfg.openaiLiveModel;
  // The status comes many times a second: leave the box alone unless something is new.
  if (!liveBusy && (liveEar !== ear || liveChosen !== chosen)) {
    liveEar = ear;
    liveChosen = chosen;
    liveModelType.classList.add('hidden');
    fillLiveModels();
    describeLiveChoice();
  }
  if (activeTab === 'settings' && !liveModels[ear]) void loadLiveModels(ear);
}

async function loadLiveModels(ear: LiveEar): Promise<void> {
  liveModels[ear] = [];
  const res = await window.astraOrb.fetchLiveModels(ear).catch(() => ({ models: [] as string[], error: 'Could not load the list' }));
  liveModels[ear] = res.models;
  if (res.error) setTimeout(() => delete liveModels[ear], 60_000); // look again later
  if (liveEar !== ear || liveBusy) return;
  // Not while the user is choosing or typing.
  if (document.activeElement !== liveModelSelect && liveModelType.classList.contains('hidden')) fillLiveModels();
  if (res.error) sayLiveModel(`${res.error}. Auto still works, or type a name.`, true);
}

async function chooseLiveModel(model: string): Promise<void> {
  const ear = liveEar;
  if (!ear || !model || liveBusy) return;
  liveBusy = true;
  liveModelSelect.disabled = liveModelInput.disabled = btnLiveModelUse.disabled = providerSelect.disabled = true;
  if (model !== 'auto') sayLiveModel(`Testing ${model}…`);
  const typing = !liveModelType.classList.contains('hidden');
  let error = 'Could not test the model';
  try {
    const res = await window.astraOrb.chooseLiveModel(ear, model);
    error = res.error ?? '';
    const cfg = res.status.providerConfig;
    liveChosen = ear === 'gemini' ? cfg.geminiLiveModel : cfg.openaiLiveModel;
  } catch {
    // Said below.
  }
  liveBusy = false;
  liveModelSelect.disabled = liveModelInput.disabled = btnLiveModelUse.disabled = providerSelect.disabled = false;
  fillLiveModels();
  if (error) {
    // Keep what was typed, so a typo can be corrected.
    if (typing) liveModelSelect.value = TYPE_A_NAME;
    sayLiveModel(`${error}. Still using ${liveChosen === 'auto' ? 'Auto' : liveChosen}.`, true);
    return;
  }
  liveModelType.classList.add('hidden');
  liveModelInput.value = '';
  if (liveChosen === 'auto') describeLiveChoice();
  else sayLiveModel(`${liveChosen} connects. It is used the next time you start listening.`);
}

liveModelSelect.addEventListener('change', () => {
  const typing = liveModelSelect.value === TYPE_A_NAME;
  liveModelType.classList.toggle('hidden', !typing);
  if (!typing) return void chooseLiveModel(liveModelSelect.value);
  sayLiveModel('Use this for a live model that is missing from the list. It is tested before it is saved.');
  liveModelInput.focus();
});
btnLiveModelUse.addEventListener('click', () => void chooseLiveModel(liveModelInput.value.trim()));
liveModelInput.addEventListener('keydown', (event) => {
  if (event.key === 'Enter') void chooseLiveModel(liveModelInput.value.trim());
});

let whisperModelInitialized = false;
let forceShowWhisperModels = false;

function renderSettings(status: LiveStatus): void {
  const ear = status.settings.provider;
  const brain = status.settings.brainMode;
  providerSelect.value = ear;
  brainSelect.value = brain;

  // Ear key badge
  const earKp = getKeyProviderForEar(ear);
  if (!earKp) {
    btnEarKey.textContent = ear === 'whisper-ws' ? 'Local WS ✓' : 'Offline ✓';
    btnEarKey.className = 'status-badge ok';
    btnEarKey.disabled = true;
  } else {
    const st = getKeyBadgeState(status, earKp);
    btnEarKey.textContent = formatKeySource(st.source);
    btnEarKey.className = `status-badge ${st.hasKey ? 'ok' : 'missing'}`;
    btnEarKey.disabled = false;
  }

  renderLiveModel(status);

  // Local Whisper server controls
  const isLocalWhisper = ear === 'whisper-local' || ear === 'whisper-ws';
  whisperBox.classList.toggle('hidden', !isLocalWhisper);
  if (isLocalWhisper) {
    const lw = status.localWhisper;
    whisperDot.classList.toggle('online', lw.running);
    whisperDetail.textContent = lw.detail;
    btnWhisperToggle.textContent = lw.running ? 'Stop' : 'Start';
    btnWhisperToggle.className = `mini-pill ${lw.running ? 'danger' : 'accent'}`;
    btnWhisperToggle.classList.toggle('hidden', !lw.installed && !lw.running);

    btnWhisperModels.classList.toggle('hidden', !lw.installed);
    const showInstall = !lw.installed || lw.installing || forceShowWhisperModels;
    whisperInstallCard.classList.toggle('hidden', !showInstall);
    if (showInstall) {
      const sc = lw.systemCheck;
      whisperPcSpec.textContent = sc.summary;
      whisperCompatPill.textContent = sc.compatible ? 'Compatible ✓' : 'Low spec';
      whisperCompatPill.className = `compat-pill ${sc.compatible ? 'ok' : 'warn'}`;
      if (!whisperModelInitialized) {
        whisperModelSelect.value = sc.recommendedModel;
        whisperModelInitialized = true;
      }
      const chosen = (whisperModelSelect.value as WhisperModelId) || 'base.en';
      whisperReqSpec.textContent = WHISPER_MODEL_REQS[chosen];
      whisperDirSpec.textContent = lw.installDir;
      whisperDirSpec.title = lw.installDir;
      btnWhisperBrowse.disabled = lw.installing;

      btnWhisperInstall.disabled = lw.installing;
      btnWhisperInstall.textContent = lw.installing ? 'Installing…' : 'Download & Install';
      whisperModelSelect.disabled = lw.installing;
      whisperProgressWrap.classList.toggle('hidden', !lw.installing);
      if (lw.installing) {
        const pct = Math.max(0, Math.min(100, lw.installProgress ?? 5));
        whisperProgressFill.style.width = `${pct}%`;
        whisperProgressPct.textContent = `${pct}%`;
      }
    }

    if (document.activeElement !== whisperUrlInput) {
      whisperUrlInput.value = ear === 'whisper-ws' ? lw.wsUrl : lw.url;
      whisperUrlInput.placeholder =
        ear === 'whisper-ws' ? 'ws://127.0.0.1:8179/ws' : 'http://127.0.0.1:8178/inference';
    }
  }

  // Brain Auth / Key badge
  const showChatGPTBtn = brain === 'chatgpt-sub' && status.chatgptAuth !== 'signed_in';
  btnChatGPTSignIn.classList.toggle('hidden', !showChatGPTBtn);
  if (status.chatgptAuth === 'signing_in') {
    btnChatGPTSignIn.textContent = 'Signing in…';
    btnChatGPTSignIn.disabled = true;
  } else if (status.chatgptAuth === 'missing') {
    btnChatGPTSignIn.textContent = 'Install Codex';
    btnChatGPTSignIn.disabled = false;
  } else {
    btnChatGPTSignIn.textContent = 'Sign in ChatGPT';
    btnChatGPTSignIn.disabled = false;
  }

  const brainKp = getKeyProviderForBrain(brain);
  if (!brainKp) {
    btnBrainKey.classList.toggle('hidden', showChatGPTBtn);
    if (brain === 'chatgpt-sub') {
      btnBrainKey.textContent = status.chatgptAuth === 'signed_in' ? 'Signed in ✓' : 'Sign in';
      btnBrainKey.className = `status-badge ${status.chatgptAuth === 'signed_in' ? 'ok' : 'missing'}`;
    } else if (brain === 'antigravity') {
      btnBrainKey.textContent = 'CLI (agy)';
      btnBrainKey.className = 'status-badge ok';
    } else {
      btnBrainKey.textContent = 'Ear direct';
      btnBrainKey.className = 'status-badge ok';
    }
    btnBrainKey.disabled = true;
  } else {
    btnBrainKey.classList.remove('hidden');
    const st = getKeyBadgeState(status, brainKp);
    btnBrainKey.textContent =
      brain === 'custom-api' && !st.hasKey ? 'Key (opt)' : formatKeySource(st.source);
    btnBrainKey.className = `status-badge ${st.hasKey || brain === 'custom-api' ? 'ok' : 'missing'}`;
    btnBrainKey.disabled = false;
  }

  // Model / Base URL inputs for ALL API Brains + signed-in ChatGPT Subscription (Codex)
  const showModelBox =
    (brain === 'chatgpt-sub' && status.chatgptAuth === 'signed_in') ||
    brain === 'openai-api' ||
    brain === 'claude-api' ||
    brain === 'openrouter-api' ||
    brain === 'gemini-vision' ||
    brain === 'custom-api';
  brainModelBox.classList.toggle('hidden', !showModelBox);
  customUrlRow.classList.toggle('hidden', brain !== 'custom-api');
  if (showModelBox) {
    const cfg = status.providerConfig;
    if (document.activeElement !== brainModelInput) {
      brainModelInput.value =
        brain === 'chatgpt-sub'
          ? cfg.codexBrainModel
          : brain === 'openai-api'
            ? cfg.openaiBrainModel
            : brain === 'claude-api'
              ? cfg.claudeBrainModel
              : brain === 'openrouter-api'
                ? cfg.openRouterModel
                : brain === 'gemini-vision'
                  ? cfg.geminiVisionModel
                  : cfg.customModel;
    }
    if (brain === 'custom-api' && document.activeElement !== brainBaseUrlInput) {
      brainBaseUrlInput.value = cfg.customBaseUrl;
    }
    const brainKeyOk =
      brain === 'chatgpt-sub' ||
      brain === 'custom-api' ||
      brain === 'openrouter-api' ||
      (brainKp !== null && getKeyBadgeState(status, brainKp).hasKey);
    if (activeTab === 'settings' && brainKeyOk && lastAutoFetchedBrain !== brain) {
      lastAutoFetchedBrain = brain;
      void triggerFetchBrainModels(brain, true);
    }
  }
}

function renderStatus(status: LiveStatus): void {
  currentStatus = status;
  const micOff = status.sessionConnected && status.micMuted;
  capsule.className = `capsule state-${status.state}${micOff ? ' mic-off' : ''}`;
  micBadge.classList.toggle('hidden', !status.sessionConnected);
  micBadge.title = micOff ? 'Listening is off' : 'Listening';
  micBadge.setAttribute('aria-label', micBadge.title);
  micOffPill.classList.toggle('hidden', !micOff);
  stateChip.textContent = status.state.replace('_', ' ');

  if (status.state === 'completed') {
    sparkGlyph.textContent = '✓';
    sparkGlyph.classList.remove('hidden');
  } else if (status.state === 'paused') {
    sparkGlyph.textContent = 'Ⅱ';
    sparkGlyph.classList.remove('hidden');
  } else {
    sparkGlyph.classList.add('hidden');
  }

  const isListening = status.state === 'listening';
  const isExecuting =
    status.state === 'acting' ||
    status.state === 'thinking' ||
    status.state === 'waiting_approval';

  idleView.classList.toggle('hidden', isListening || isExecuting);
  listenView.classList.toggle('hidden', !isListening);
  actingView.classList.toggle('hidden', !isExecuting);

  if (isListening) {
    if (micOff) {
      listenLabel.textContent = `Listening off${status.shortcut ? ` · ${status.shortcut}` : ''}`;
      stopWaveformLoop();
    } else {
      listenLabel.textContent = status.statusText || 'Listening...';
      startWaveformLoop();
    }
  } else {
    stopWaveformLoop();
  }

  if (isExecuting) {
    actingTitle.textContent = status.statusText || 'Working…';
    actingSub.textContent = status.subStatusText || 'Press Esc to take control';
    if (status.progress !== null && status.state === 'acting') {
      progressFill.classList.remove('indeterminate');
      progressFill.style.width = `${Math.max(12, Math.min(100, status.progress))}%`;
    } else {
      progressFill.classList.add('indeterminate');
    }
  }

  if (!isListening && !isExecuting && status.state === 'paused') {
    capsuleInput.placeholder = 'Paused — type or click mic to resume';
  } else if (!isListening && !isExecuting) {
    capsuleInput.placeholder = 'Ask Astra Live anything...';
  }

  const keys = status.shortcut ? ` (${status.shortcut})` : '';
  btnMic.title = `${status.sessionConnected && !micOff ? 'Stop listening' : 'Start listening'}${keys}`;
  btnPanelMic.title = `Toggle Voice${keys}`;
  btnMic.classList.toggle('hidden', isListening && !micOff);
  btnPause.classList.toggle('hidden', !isExecuting);
  btnStop.classList.toggle('hidden', !(isListening || isExecuting));
  btnPanelMic.classList.toggle('active', status.sessionConnected && !micOff);

  toggleVoice.checked = status.settings.voiceRepliesEnabled;
  toggleScreen.checked = status.settings.screenStreamEnabled;
  toggleFast.checked = status.settings.fastModelFirst;
  toggleMuteWorking.checked = status.settings.muteWhileWorking;
  toggleNoisy.checked = status.settings.noisyRoom;
  if (!pressingShortcut) {
    btnShortcut.textContent = status.shortcut ?? 'None';
    btnShortcutReset.classList.toggle('hidden', status.shortcut === DEFAULT_SHORTCUT);
  }
  askSelect.value = status.settings.askMode;
  askHint.textContent = ASK_HINTS[status.settings.askMode];
  btnStopSpeaking.classList.toggle('hidden', !status.isSpeaking);

  captureMeta.textContent = status.captureStats.active
    ? `Screen · ${status.captureStats.framesCaptured}f`
    : 'Screen 1 fps';

  const isDirectRealtime =
    status.settings.brainMode === 'direct' &&
    (status.settings.provider === 'gemini' || status.settings.provider === 'openai');
  const screenToggleLabel = toggleScreen.closest('.mini-toggle') as HTMLElement | null;
  toggleScreen.disabled = !isDirectRealtime;
  if (screenToggleLabel) {
    screenToggleLabel.classList.toggle('disabled', !isDirectRealtime);
    screenToggleLabel.title = isDirectRealtime
      ? '1 fps diffed screen stream for Direct Live mode'
      : 'Smart Brain captures screenshots on demand automatically (1 fps stream is only for Direct Live)';
  }
  if (!isDirectRealtime) {
    toggleScreen.checked = false;
    captureMeta.textContent = 'Vision: On-demand ✓';
  }

  renderActivity(status);
  renderSettings(status);
}

// Form submissions
idleView.addEventListener('submit', (e) => {
  e.preventDefault();
  const text = capsuleInput.value.trim();
  if (!text) return;
  capsuleInput.value = '';
  window.astraOrb.sendText(text);
});

panelForm.addEventListener('submit', (e) => {
  e.preventDefault();
  const text = panelInput.value.trim();
  if (!text) return;
  panelInput.value = '';
  window.astraOrb.sendText(text);
});

// Tabs & Stack quick-jump chips
tabActivity.addEventListener('click', () => setActiveTab('activity'));
tabSettings.addEventListener('click', () => setActiveTab('settings'));
chipEar.addEventListener('click', () => setActiveTab('settings'));
chipBrain.addEventListener('click', () => setActiveTab('settings'));
btnUpdatePill.addEventListener('click', () => {
  void window.astraOrb.downloadUpdate();
});

btnExpand.addEventListener('click', () => setExpandedState(!expanded));
btnMinimize.addEventListener('click', () => setExpandedState(false));
btnMic.addEventListener('click', () => window.astraOrb.toggleListen());
btnPanelMic.addEventListener('click', () => window.astraOrb.toggleListen());
btnPause.addEventListener('click', () => window.astraOrb.togglePause());
btnStop.addEventListener('click', () => window.astraOrb.stopAction());
btnHistory.addEventListener('click', () => window.astraOrb.openHistory());

providerSelect.addEventListener('change', () => {
  keyPanel.classList.add('hidden');
  window.astraOrb.updateSettings({ provider: providerSelect.value as RealtimeProvider });
});

brainSelect.addEventListener('change', () => {
  keyPanel.classList.add('hidden');
  fetchedModelsRow.classList.add('hidden');
  customModelRow.classList.remove('hidden');
  brainModelSelect.innerHTML = '';
  lastAutoFetchedBrain = null;
  window.astraOrb.updateSettings({ brainMode: brainSelect.value as BrainMode });
});

btnEarKey.addEventListener('click', () => {
  const kp = getKeyProviderForEar(providerSelect.value as RealtimeProvider);
  if (kp) openKeyEditor(kp);
});

btnBrainKey.addEventListener('click', () => {
  const kp = getKeyProviderForBrain(brainSelect.value as BrainMode);
  if (kp) openKeyEditor(kp);
});

btnChatGPTSignIn.addEventListener('click', async () => {
  const next = await window.astraOrb.signInWithChatGPT();
  renderStatus(next);
});

btnWhisperToggle.addEventListener('click', async () => {
  const running = currentStatus?.localWhisper.running ?? false;
  btnWhisperToggle.disabled = true;
  btnWhisperToggle.textContent = running ? 'Stopping…' : 'Starting…';
  try {
    const next = await window.astraOrb.controlLocalWhisper(running ? 'stop' : 'start');
    renderStatus(next);
  } finally {
    btnWhisperToggle.disabled = false;
  }
});

btnWhisperProbe.addEventListener('click', async () => {
  const next = await window.astraOrb.controlLocalWhisper('probe');
  renderStatus(next);
});

whisperModelSelect.addEventListener('change', () => {
  const chosen = (whisperModelSelect.value as WhisperModelId) || 'base.en';
  whisperReqSpec.textContent = WHISPER_MODEL_REQS[chosen];
});

btnWhisperBrowse.addEventListener('click', async () => {
  const next = await window.astraOrb.pickWhisperDir();
  renderStatus(next);
});

btnWhisperModels.addEventListener('click', () => {
  forceShowWhisperModels = !forceShowWhisperModels;
  if (currentStatus) renderSettings(currentStatus);
});

btnWhisperInstall.addEventListener('click', async () => {
  const chosen = (whisperModelSelect.value as WhisperModelId) || 'base.en';
  btnWhisperInstall.disabled = true;
  btnWhisperInstall.textContent = 'Installing…';
  try {
    const next = await window.astraOrb.installLocalWhisper(chosen);
    forceShowWhisperModels = false;
    renderStatus(next);
  } finally {
    btnWhisperInstall.disabled = false;
  }
});

btnWhisperUrlSave.addEventListener('click', async () => {
  const val = whisperUrlInput.value.trim();
  if (!val) return;
  const ear = providerSelect.value as RealtimeProvider;
  const update: EndpointConfigUpdate =
    ear === 'whisper-ws' ? { whisperWsUrl: val } : { whisperServerUrl: val };
  const next = await window.astraOrb.saveEndpointConfig(update);
  renderStatus(next);
});

let lastAutoFetchedBrain: string | null = null;

async function triggerFetchBrainModels(brain: BrainMode, silent = false): Promise<void> {
  if (!silent) {
    btnBrainModelFetch.disabled = true;
    btnBrainModelRefresh.disabled = true;
    btnBrainModelFetch.textContent = '…';
  }
  try {
    const res = await window.astraOrb.fetchBrainModels(brain);
    if (brainSelect.value !== brain) return;
    brainModelSelect.innerHTML = '';
    if (res.models.length > 0) {
      const currentVal = brainModelInput.value.trim() || 'auto';
      const autoOpt = document.createElement('option');
      autoOpt.value = 'auto';
      autoOpt.textContent = `auto (latest · ${res.models.length} models)`;
      brainModelSelect.appendChild(autoOpt);

      for (const id of res.models) {
        const opt = document.createElement('option');
        opt.value = id;
        opt.textContent = id;
        brainModelSelect.appendChild(opt);
      }

      const customOpt = document.createElement('option');
      customOpt.value = '__custom__';
      customOpt.textContent = 'Custom model ID…';
      brainModelSelect.appendChild(customOpt);

      const inList = currentVal === 'auto' || res.models.includes(currentVal);
      brainModelSelect.value = inList ? currentVal : '__custom__';
      fetchedModelsRow.classList.remove('hidden');
      customModelRow.classList.toggle('hidden', inList);
      if (!silent) btnBrainModelFetch.textContent = `${res.models.length} ✓`;
    } else if (!silent) {
      fetchedModelsRow.classList.add('hidden');
      customModelRow.classList.remove('hidden');
      btnBrainModelFetch.textContent = res.error ? 'Err' : '0';
    }
    if (!silent) {
      setTimeout(() => {
        btnBrainModelFetch.textContent = '↻ Fetch';
        btnBrainModelFetch.disabled = false;
        btnBrainModelRefresh.disabled = false;
      }, 1500);
    }
  } catch {
    if (!silent) {
      btnBrainModelFetch.textContent = '↻ Fetch';
      btnBrainModelFetch.disabled = false;
      btnBrainModelRefresh.disabled = false;
    }
  }
}

brainModelSelect.addEventListener('change', () => {
  if (brainModelSelect.value === '__custom__') {
    customModelRow.classList.remove('hidden');
    brainModelInput.focus();
    return;
  }
  if (brainModelSelect.value) {
    customModelRow.classList.add('hidden');
    brainModelInput.value = brainModelSelect.value;
    btnBrainModelSave.click();
  }
});

btnBrainModelRefresh.addEventListener('click', () => {
  const brain = brainSelect.value as BrainMode;
  lastAutoFetchedBrain = brain;
  void triggerFetchBrainModels(brain, false);
});

btnBrainModelFetch.addEventListener('click', () => {
  const brain = brainSelect.value as BrainMode;
  lastAutoFetchedBrain = brain;
  void triggerFetchBrainModels(brain, false);
});

btnBrainModelSave.addEventListener('click', async () => {
  const brain = brainSelect.value as BrainMode;
  const model = brainModelInput.value.trim();
  const baseUrl = brainBaseUrlInput.value.trim();
  const update: EndpointConfigUpdate = {};
  if (brain === 'chatgpt-sub' && model) update.codexBrainModel = model;
  else if (brain === 'openai-api' && model) update.openaiBrainModel = model;
  else if (brain === 'claude-api' && model) update.claudeBrainModel = model;
  else if (brain === 'openrouter-api' && model) update.openRouterModel = model;
  else if (brain === 'gemini-vision' && model) update.geminiVisionModel = model;
  else if (brain === 'custom-api') {
    if (model) update.customModel = model;
    if (baseUrl) update.customBaseUrl = baseUrl;
  }
  const next = await window.astraOrb.saveEndpointConfig(update);
  renderStatus(next);
});

btnKeyCancel.addEventListener('click', () => {
  keyInput.value = '';
  keyPanel.classList.add('hidden');
});

btnKeySave.addEventListener('click', async () => {
  const apiKey = keyInput.value.trim();
  if (!apiKey) return;
  const next = await window.astraOrb.saveApiKey({ provider: pendingKeyTarget, apiKey });
  keyInput.value = '';
  keyPanel.classList.add('hidden');
  renderStatus(next);
});

toggleVoice.addEventListener('change', () => {
  window.astraOrb.updateSettings({ voiceRepliesEnabled: toggleVoice.checked });
  if (!toggleVoice.checked) {
    player.stop();
  }
});

askSelect.addEventListener('change', () => {
  window.astraOrb.updateSettings({ askMode: askSelect.value as AskMode });
});

toggleMuteWorking.addEventListener('change', () => {
  window.astraOrb.updateSettings({ muteWhileWorking: toggleMuteWorking.checked });
});

toggleNoisy.addEventListener('change', () => {
  window.astraOrb.updateSettings({ noisyRoom: toggleNoisy.checked });
});

const SHORTCUT_HINT = 'Works in every app and never stops a task. Click it to choose other keys.';
let pressingShortcut = false;

function sayShortcut(text: string, problem = false): void {
  shortcutHint.textContent = text;
  shortcutHint.classList.toggle('problem', problem);
}
sayShortcut(SHORTCUT_HINT);

function setPressingShortcut(pressing: boolean): void {
  if (pressing === pressingShortcut) return;
  pressingShortcut = pressing;
  btnShortcut.classList.toggle('pressing', pressing);
  window.astraOrb.pressingShortcut(pressing);
  if (pressing) {
    btnShortcut.textContent = 'Press keys…';
    sayShortcut('Press the new keys, or Esc to keep the old ones.');
  } else if (currentStatus) btnShortcut.textContent = currentStatus.shortcut ?? 'None';
}

async function saveShortcut(keys: string): Promise<void> {
  const res = await window.astraOrb.setShortcut(keys);
  renderStatus(res.status);
  if (res.error) sayShortcut(`${res.error}. Still using ${res.status.shortcut ?? 'none'}.`, true);
  else sayShortcut(`Saved. ${keys} now switches listening on and off.`);
}

btnShortcut.addEventListener('click', () => {
  if (pressingShortcut) return;
  setPressingShortcut(true);
  btnShortcut.focus();
});
btnShortcut.addEventListener('blur', () => {
  if (!pressingShortcut) return;
  setPressingShortcut(false);
  sayShortcut(SHORTCUT_HINT);
});
btnShortcut.addEventListener('keydown', (event) => {
  if (!pressingShortcut) return;
  event.preventDefault();
  if (event.key === 'Escape') {
    setPressingShortcut(false);
    sayShortcut(SHORTCUT_HINT);
    return;
  }
  const keys = shortcutFromKeys(event);
  if (!keys) return;
  const problem = event.metaKey ? 'Windows keeps the Win key for itself' : shortcutProblem(keys);
  if (problem) {
    sayShortcut(`${keys}: ${problem}.`, true);
    return;
  }
  setPressingShortcut(false);
  void saveShortcut(keys);
});
// Space and Enter would otherwise click the button again when they are let go.
btnShortcut.addEventListener('keyup', (event) => event.preventDefault());
btnShortcutReset.addEventListener('click', () => void saveShortcut(DEFAULT_SHORTCUT));

toggleFast.addEventListener('change', () => {
  window.astraOrb.updateSettings({ fastModelFirst: toggleFast.checked });
});

toggleScreen.addEventListener('change', () => {
  window.astraOrb.updateSettings({ screenStreamEnabled: toggleScreen.checked });
});

btnStopSpeaking.addEventListener('click', () => {
  player.stop();
  window.astraOrb.stopSpeaking();
});

btnSmoke.addEventListener('click', async () => {
  btnSmoke.disabled = true;
  btnSmoke.textContent = 'Testing…';
  try {
    const result = await window.astraOrb.runSmokeTest();
    btnSmoke.textContent = result.success ? 'Passed ✓' : 'Check';
    setTimeout(() => {
      btnSmoke.textContent = 'Smoke Test';
      btnSmoke.disabled = false;
    }, 2000);
  } catch {
    btnSmoke.textContent = 'Error';
    setTimeout(() => {
      btnSmoke.textContent = 'Smoke Test';
      btnSmoke.disabled = false;
    }, 2000);
  }
});

btnClose.addEventListener('click', () => {
  mic.stop();
  player.stop();
  window.astraOrb.closeApp();
});

// Audio streaming & playback hooks
window.astraOrb.onMicControl(({ active, sampleRate }) => {
  if (active) {
    void mic
      .start(
        sampleRate,
        (pcm16Base64, rate) => {
          window.astraOrb.sendAudioInput({ pcm16Base64, sampleRate: rate });
        },
        (rms) => {
          liveAudioLevel = Math.max(liveAudioLevel, rms);
        },
        () => window.astraOrb.reportMicProblem('The microphone was disconnected.')
      )
      .catch((err: unknown) => {
        console.error('[Astra Live] Mic capture failed:', err);
        const name = err instanceof DOMException ? err.name : '';
        window.astraOrb.reportMicProblem(
          name === 'NotAllowedError'
            ? 'Windows is blocking the microphone. Allow it in Settings > Privacy > Microphone.'
            : name === 'NotFoundError'
              ? 'No microphone found. Connect one and click Mic again.'
              : name === 'NotReadableError'
                ? 'The microphone is in use by another app or not working.'
                : `The microphone could not be opened (${name || String(err)}).`
        );
      });
  } else {
    mic.stop();
  }
});

window.astraOrb.onAudioOutput(({ pcm16Base64, sampleRate }) => {
  if (currentStatus?.settings.voiceRepliesEnabled) {
    player.enqueue(pcm16Base64, sampleRate);
  }
});

window.astraOrb.onAudioStop(() => {
  player.stop();
});

// Smooth pointer drag on spark handle & panel header
function attachDragHandle(el: HTMLElement, onClickIfNotDragged?: () => void): void {
  let dragging = false;
  let movedEnough = false;
  let startX = 0;
  let startY = 0;
  let lastX = 0;
  let lastY = 0;

  el.addEventListener('pointerdown', (e) => {
    if (e.button !== 0) return;
    if ((e.target as HTMLElement).closest('button') && el !== dragHandle) return;
    dragging = true;
    movedEnough = false;
    startX = e.screenX;
    startY = e.screenY;
    lastX = e.screenX;
    lastY = e.screenY;
    el.setPointerCapture(e.pointerId);
  });

  el.addEventListener('pointermove', (e) => {
    if (!dragging) return;
    if (!movedEnough && Math.hypot(e.screenX - startX, e.screenY - startY) >= 5) {
      movedEnough = true;
    }
    if (movedEnough) {
      const dx = e.screenX - lastX;
      const dy = e.screenY - lastY;
      if (dx !== 0 || dy !== 0) {
        window.astraOrb.dragMove(dx, dy);
      }
    }
    lastX = e.screenX;
    lastY = e.screenY;
  });

  el.addEventListener('pointerup', (e) => {
    if (!dragging) return;
    dragging = false;
    if (el.hasPointerCapture(e.pointerId)) {
      el.releasePointerCapture(e.pointerId);
    }
    if (!movedEnough && onClickIfNotDragged) {
      onClickIfNotDragged();
    }
  });
}

attachDragHandle(dragHandle, () => setExpandedState(!expanded));
attachDragHandle(panelDragHandle);

// Initial hydration & live subscription
window.astraOrb.onStatusChanged(renderStatus);
void window.astraOrb.getStatus().then(renderStatus);
