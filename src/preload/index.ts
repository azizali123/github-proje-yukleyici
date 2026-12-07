import { contextBridge, ipcRenderer } from 'electron';
import type { ElectronApiBridge } from '../main/ipc/channels';

// IMPORTANT: With sandbox: true, preload MUST NOT import Node.js built-ins.
// Channel names are mirrored as string literals so this preload has zero Node dependencies.
const CHANNELS = {
  AUTH_GET_STATUS: 'auth:get-status',
  AUTH_GET_SCOPE_INFO: 'auth:get-scope-info',
  AUTH_START_DEVICE_FLOW: 'auth:start-device-flow',
  AUTH_CANCEL_DEVICE_FLOW: 'auth:cancel-device-flow',
  AUTH_LOGIN_PAT: 'auth:login-pat',
  AUTH_LOGOUT: 'auth:logout',
  DIALOG_SELECT_FOLDER: 'dialog:select-folder',
  GITHUB_LIST_ORGS: 'github:list-orgs',
  GITHUB_CHECK_REPO: 'github:check-repo',
  PROJECT_ANALYZE: 'project:analyze',
  PROJECT_SIMULATE_LOCAL: 'project:simulate-local',
  PROJECT_START_UPLOAD: 'project:start-upload',
  PROJECT_CANCEL_UPLOAD: 'project:cancel-upload',
  PROJECT_LIST: 'project:list',
  PROJECT_REVERIFY: 'project:reverify',
  SHELL_OPEN_EXTERNAL: 'shell:open-external',
  EVENT_UPLOAD_PROGRESS: 'upload:progress',
  EVENT_AUTH_EXPIRED: 'auth:expired',
  EVENT_DEVICE_FLOW_STATUS: 'device-flow:status'
} as const;

const api: ElectronApiBridge = {
  getAuthStatus: () => ipcRenderer.invoke(CHANNELS.AUTH_GET_STATUS),
  getScopeInfo: (input) => ipcRenderer.invoke(CHANNELS.AUTH_GET_SCOPE_INFO, input),
  startDeviceFlow: (input) => ipcRenderer.invoke(CHANNELS.AUTH_START_DEVICE_FLOW, input),
  cancelDeviceFlow: () => ipcRenderer.invoke(CHANNELS.AUTH_CANCEL_DEVICE_FLOW),
  loginWithPat: (input) => ipcRenderer.invoke(CHANNELS.AUTH_LOGIN_PAT, input),
  logout: () => ipcRenderer.invoke(CHANNELS.AUTH_LOGOUT),

  selectFolder: () => ipcRenderer.invoke(CHANNELS.DIALOG_SELECT_FOLDER),
  listOrgs: () => ipcRenderer.invoke(CHANNELS.GITHUB_LIST_ORGS),
  checkRepo: (input) => ipcRenderer.invoke(CHANNELS.GITHUB_CHECK_REPO, input),
  analyzeProject: (input) => ipcRenderer.invoke(CHANNELS.PROJECT_ANALYZE, input),
  simulateLocal: (input) => ipcRenderer.invoke(CHANNELS.PROJECT_SIMULATE_LOCAL, input),
  startUpload: (input) => ipcRenderer.invoke(CHANNELS.PROJECT_START_UPLOAD, input),
  cancelUpload: (input) => ipcRenderer.invoke(CHANNELS.PROJECT_CANCEL_UPLOAD, input),

  listProjects: () => ipcRenderer.invoke(CHANNELS.PROJECT_LIST),
  reverifyProject: (input) => ipcRenderer.invoke(CHANNELS.PROJECT_REVERIFY, input),
  openExternal: (input) => ipcRenderer.invoke(CHANNELS.SHELL_OPEN_EXTERNAL, input),

  onUploadProgress: (cb) => {
    const listener = (_event: Electron.IpcRendererEvent, payload: Parameters<typeof cb>[0]): void => cb(payload);
    ipcRenderer.on(CHANNELS.EVENT_UPLOAD_PROGRESS, listener);
    return () => ipcRenderer.removeListener(CHANNELS.EVENT_UPLOAD_PROGRESS, listener);
  },
  onAuthExpired: (cb) => {
    const listener = (_event: Electron.IpcRendererEvent, reason: string): void => cb(reason);
    ipcRenderer.on(CHANNELS.EVENT_AUTH_EXPIRED, listener);
    return () => ipcRenderer.removeListener(CHANNELS.EVENT_AUTH_EXPIRED, listener);
  },
  onDeviceFlowStatus: (cb) => {
    const listener = (_event: Electron.IpcRendererEvent, payload: Parameters<typeof cb>[0]): void => cb(payload);
    ipcRenderer.on(CHANNELS.EVENT_DEVICE_FLOW_STATUS, listener);
    return () => ipcRenderer.removeListener(CHANNELS.EVENT_DEVICE_FLOW_STATUS, listener);
  }
};

contextBridge.exposeInMainWorld('electronApi', api);
