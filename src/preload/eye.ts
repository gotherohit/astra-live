import { contextBridge, ipcRenderer } from 'electron';
import { EYE_REPLY, EYE_REQUEST, type EyeReply, type EyeRequest } from '../shared/eye-protocol';

const api = {
  onRequest: (cb: (req: EyeRequest) => void) => {
    ipcRenderer.on(EYE_REQUEST, (_event, req: EyeRequest) => cb(req));
  },
  reply: (msg: EyeReply) => ipcRenderer.send(EYE_REPLY, msg)
};
export type AstraEyeAPI = typeof api;

contextBridge.exposeInMainWorld('astraEye', api);
