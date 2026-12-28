import { contextBridge, ipcRenderer } from 'electron'
contextBridge.exposeInMainWorld('bridge', { ask: (call: number, what: string, a: unknown, b: unknown) => ipcRenderer.invoke('connector', call, what, a, b) })
