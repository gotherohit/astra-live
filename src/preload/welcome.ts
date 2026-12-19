import { contextBridge, ipcRenderer } from 'electron';
import { IPC } from '../shared/ipc-channels';
import type { AppSettings, LiveStatus, WhisperModelId } from '../shared/types';

export interface AstraWelcomeAPI {
  getStatus: () => Promise<LiveStatus>;
  updateSettings: (partial: Partial<AppSettings>) => void;
  pickWhisperDir: () => Promise<LiveStatus>;
  installLocalWhisper: (model: WhisperModelId) => Promise<LiveStatus>;
  signInWithChatGPT: () => Promise<LiveStatus>;
  completeOnboarding: () => void;
  onStatusChanged: (callback: (status: LiveStatus) => void) => () => void;
}

const api: AstraWelcomeAPI = {
  getStatus: () => ipcRenderer.invoke(IPC.ORB_GET_STATUS),
  updateSettings: (partial) => ipcRenderer.send(IPC.ORB_UPDATE_SETTINGS, partial),
  pickWhisperDir: () => ipcRenderer.invoke(IPC.ORB_PICK_WHISPER_DIR),
  installLocalWhisper: (model) => ipcRenderer.invoke(IPC.ORB_LOCAL_WHISPER_INSTALL, model),
  signInWithChatGPT: () => ipcRenderer.invoke(IPC.ORB_CHATGPT_SIGNIN),
  completeOnboarding: () => ipcRenderer.send(IPC.WELCOME_COMPLETE),
  onStatusChanged: (callback) => {
    const listener = (_event: Electron.IpcRendererEvent, status: LiveStatus) => {
      callback(status);
    };
    ipcRenderer.on(IPC.ORB_STATUS_CHANGED, listener);
    return () => ipcRenderer.removeListener(IPC.ORB_STATUS_CHANGED, listener);
  }
};

contextBridge.exposeInMainWorld('astraWelcome', api);
