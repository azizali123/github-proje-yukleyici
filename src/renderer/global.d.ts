import type { ElectronApiBridge } from '../main/ipc/channels';

declare global {
  interface Window {
    electronApi: ElectronApiBridge;
  }
}

export {};
