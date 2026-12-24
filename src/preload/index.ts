import { contextBridge, ipcRenderer } from 'electron'
contextBridge.exposeInMainWorld('register', {
  call: (channel: string, input: unknown, pin?: string) => ipcRenderer.invoke('api', channel, input, pin),
  on: (cb: (event: string, payload: unknown) => void) => {
    const fn = (_: unknown, event: string, payload: unknown): void => cb(event, payload)
    ipcRenderer.on('event', fn)
    return () => { ipcRenderer.off('event', fn) }
  }
})
