import { contextBridge, ipcRenderer } from 'electron';
import { IPC } from '../shared/ipc-channels';
import type {
  AppSettings,
  AudioChunkPayload,
  EndpointConfigUpdate,
  LiveStatus,
  SetupKeyRequest,
  SmokeTestResult,
  WhisperModelId
} from '../shared/types';

export interface MicControlPayload {
  active: boolean;
  sampleRate: number;
}

export interface AstraOrbAPI {
  getStatus: () => Promise<LiveStatus>;
  setExpanded: (expanded: boolean) => void;
  toggleListen: () => void;
  togglePause: () => void;
  stopAction: () => void;
  sendText: (text: string) => void;
  updateSettings: (partial: Partial<AppSettings>) => void;
  saveApiKey: (req: SetupKeyRequest) => Promise<LiveStatus>;
  saveEndpointConfig: (update: EndpointConfigUpdate) => Promise<LiveStatus>;
  fetchBrainModels: (brainMode: AppSettings['brainMode']) => Promise<{ models: string[]; error?: string }>;
  fetchLiveModels: (provider: 'gemini' | 'openai') => Promise<{ models: string[]; error?: string }>;
  /** Tests the model first. With an error, nothing was changed. */
  chooseLiveModel: (provider: 'gemini' | 'openai', model: string) => Promise<{ status: LiveStatus; error?: string }>;
  controlLocalWhisper: (action: 'start' | 'stop' | 'probe') => Promise<LiveStatus>;
  installLocalWhisper: (model: WhisperModelId) => Promise<LiveStatus>;
  pickWhisperDir: () => Promise<LiveStatus>;
  downloadUpdate: () => Promise<void>;
  signInWithChatGPT: () => Promise<LiveStatus>;
  stopSpeaking: () => void;
  sendAudioInput: (payload: AudioChunkPayload) => void;
  reportMicProblem: (reason: string) => void;
  runSmokeTest: () => Promise<SmokeTestResult>;
  openHistory: () => void;
  closeApp: () => void;
  dragMove: (dx: number, dy: number) => void;
  /** While true, the current shortcut does nothing, so it can be pressed as the new one. */
  pressingShortcut: (pressing: boolean) => void;
  /** With an error, the old shortcut still works. */
  setShortcut: (shortcut: string) => Promise<{ status: LiveStatus; error?: string }>;
  onStatusChanged: (callback: (status: LiveStatus) => void) => () => void;
  onAudioOutput: (callback: (payload: AudioChunkPayload) => void) => () => void;
  onAudioStop: (callback: () => void) => () => void;
  onMicControl: (callback: (payload: MicControlPayload) => void) => () => void;
}

const api: AstraOrbAPI = {
  getStatus: () => ipcRenderer.invoke(IPC.ORB_GET_STATUS),
  setExpanded: (expanded) => ipcRenderer.send(IPC.ORB_SET_EXPANDED, expanded),
  toggleListen: () => ipcRenderer.send(IPC.ORB_TOGGLE_LISTEN),
  togglePause: () => ipcRenderer.send(IPC.ORB_TOGGLE_PAUSE),
  stopAction: () => ipcRenderer.send(IPC.ORB_STOP_ACTION),
  sendText: (text) => ipcRenderer.send(IPC.ORB_SEND_TEXT, text),
  updateSettings: (partial) => ipcRenderer.send(IPC.ORB_UPDATE_SETTINGS, partial),
  saveApiKey: (req) => ipcRenderer.invoke(IPC.ORB_SAVE_API_KEY, req),
  saveEndpointConfig: (update) => ipcRenderer.invoke(IPC.ORB_SAVE_ENDPOINT_CONFIG, update),
  fetchBrainModels: (brainMode) => ipcRenderer.invoke(IPC.ORB_FETCH_BRAIN_MODELS, brainMode),
  fetchLiveModels: (provider) => ipcRenderer.invoke(IPC.ORB_FETCH_LIVE_MODELS, provider),
  chooseLiveModel: (provider, model) => ipcRenderer.invoke(IPC.ORB_CHOOSE_LIVE_MODEL, provider, model),
  controlLocalWhisper: (action) => ipcRenderer.invoke(IPC.ORB_LOCAL_WHISPER_CONTROL, action),
  installLocalWhisper: (model) => ipcRenderer.invoke(IPC.ORB_LOCAL_WHISPER_INSTALL, model),
  pickWhisperDir: () => ipcRenderer.invoke(IPC.ORB_PICK_WHISPER_DIR),
  downloadUpdate: () => ipcRenderer.invoke(IPC.ORB_DOWNLOAD_UPDATE),
  signInWithChatGPT: () => ipcRenderer.invoke(IPC.ORB_CHATGPT_SIGNIN),
  stopSpeaking: () => ipcRenderer.send(IPC.ORB_STOP_SPEAKING),
  sendAudioInput: (payload) => ipcRenderer.send(IPC.ORB_AUDIO_INPUT, payload),
  reportMicProblem: (reason) => ipcRenderer.send(IPC.ORB_MIC_PROBLEM, reason),
  runSmokeTest: () => ipcRenderer.invoke(IPC.ORB_RUN_SMOKE_TEST),
  openHistory: () => ipcRenderer.send(IPC.ORB_OPEN_HISTORY),
  closeApp: () => ipcRenderer.send(IPC.ORB_CLOSE_APP),
  pressingShortcut: (pressing) => ipcRenderer.send(IPC.ORB_PRESSING_SHORTCUT, pressing),
  setShortcut: (shortcut) => ipcRenderer.invoke(IPC.ORB_SET_SHORTCUT, shortcut),
  dragMove: (dx, dy) => ipcRenderer.send(IPC.ORB_DRAG_MOVE, { dx, dy }),
  onStatusChanged: (callback) => {
    const listener = (_event: Electron.IpcRendererEvent, status: LiveStatus) => {
      callback(status);
    };
    ipcRenderer.on(IPC.ORB_STATUS_CHANGED, listener);
    return () => ipcRenderer.removeListener(IPC.ORB_STATUS_CHANGED, listener);
  },
  onAudioOutput: (callback) => {
    const listener = (_event: Electron.IpcRendererEvent, payload: AudioChunkPayload) => {
      callback(payload);
    };
    ipcRenderer.on(IPC.ORB_AUDIO_OUTPUT, listener);
    return () => ipcRenderer.removeListener(IPC.ORB_AUDIO_OUTPUT, listener);
  },
  onAudioStop: (callback) => {
    const listener = () => callback();
    ipcRenderer.on(IPC.ORB_AUDIO_STOP, listener);
    return () => ipcRenderer.removeListener(IPC.ORB_AUDIO_STOP, listener);
  },
  onMicControl: (callback) => {
    const listener = (_event: Electron.IpcRendererEvent, payload: MicControlPayload) => {
      callback(payload);
    };
    ipcRenderer.on(IPC.ORB_MIC_CONTROL, listener);
    return () => ipcRenderer.removeListener(IPC.ORB_MIC_CONTROL, listener);
  }
};

contextBridge.exposeInMainWorld('astraOrb', api);
