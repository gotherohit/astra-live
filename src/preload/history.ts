import { contextBridge, ipcRenderer } from 'electron';
import { IPC } from '../shared/ipc-channels';
import type { LiveSessionSummary, LiveSessionTranscript } from '../shared/types';

export interface AstraHistoryAPI {
  listSessions: () => Promise<LiveSessionSummary[]>;
  readSession: (id: string) => Promise<LiveSessionTranscript | null>;
  deleteSession: (id: string) => Promise<boolean>;
}

const api: AstraHistoryAPI = {
  listSessions: () => ipcRenderer.invoke(IPC.HISTORY_LIST),
  readSession: (id) => ipcRenderer.invoke(IPC.HISTORY_READ, id),
  deleteSession: (id) => ipcRenderer.invoke(IPC.HISTORY_DELETE, id)
};

contextBridge.exposeInMainWorld('astraHistory', api);
