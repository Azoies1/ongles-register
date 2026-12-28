// Where a connector file runs: a hidden window with no Node, no files, no storage that lasts and no internet of its own.
import { randomUUID } from 'node:crypto'
import { join } from 'node:path'
import { BrowserWindow, ipcMain, protocol, session } from 'electron'
import type { ConnectorBox } from './context'

type Ask = (what: string, a: unknown, b: unknown) => Promise<unknown>
interface Box { sha: string; win: BrowserWindow; ready: Promise<void>; gone: Promise<never>; calls: Map<number, Ask> }
const boxes = new Map<string, Box>()
let calls = 0

protocol.registerSchemesAsPrivileged([{ scheme: 'connector', privileges: { standard: true, secure: true } }])
const CSP = "default-src 'none'; script-src 'self'; base-uri 'none'; form-action 'none'"

ipcMain.handle('connector', (event, call: number, what: string, a: unknown, b: unknown) => {
  const box = [...boxes.values()].find((x) => !x.win.isDestroyed() && x.win.webContents === event.sender)
  const ask = box?.calls.get(call)
  if (!ask || event.senderFrame?.parent !== null) throw new Error('Not allowed')
  return ask(what, a, b)
})

function open(sha: string, script: string): Box {
  const ses = session.fromPartition(`connector-${randomUUID()}`) // in memory only
  ses.protocol.handle('connector', (req) => {
    const file = new URL(req.url).pathname
    const headers = { 'content-security-policy': CSP, 'x-dns-prefetch-control': 'off' }
    if (file === '/') return new Response('<!doctype html><script src="/run.js"></script>', { headers: { ...headers, 'content-type': 'text/html' } })
    return file === '/run.js' ? new Response(script, { headers: { ...headers, 'content-type': 'text/javascript; charset=utf-8' } }) : new Response(null, { status: 404 })
  })
  ses.webRequest.onBeforeRequest((d, done) => done({ cancel: !d.url.startsWith('connector://') }))
  ses.setPermissionRequestHandler((_wc, _permission, done) => done(false))
  ses.setPermissionCheckHandler(() => false)
  ses.on('will-download', (e) => e.preventDefault())
  const win = new BrowserWindow({ show: false, webPreferences: { session: ses, preload: join(__dirname, '../preload/connector.cjs'), contextIsolation: true, sandbox: true, nodeIntegration: false, backgroundThrottling: false } })
  const wc = win.webContents
  wc.setWebRTCIPHandlingPolicy('disable_non_proxied_udp')
  wc.setWindowOpenHandler(() => ({ action: 'deny' }))
  wc.on('will-navigate', (e) => e.preventDefault())
  const gone = new Promise<never>((_, no) => { const stop = (): void => no(new Error('The connector stopped.')); wc.on('render-process-gone', stop); win.on('closed', stop) })
  gone.catch(() => {})
  // A proxy that leads nowhere: whatever slips past the rules above still has no way out.
  const ready = ses.setProxy({ proxyRules: 'socks5://127.0.0.1:9', proxyBypassRules: '<-loopback>' }).then(() => win.loadURL('connector://run/'))
  ready.catch(() => {})
  return { sha, win, ready, gone, calls: new Map() }
}

function stop(id: string): void {
  const box = boxes.get(id)
  boxes.delete(id)
  if (box && !box.win.isDestroyed()) box.win.destroy()
}
export const closeConnectors = (): void => [...boxes.keys()].forEach(stop)

export const connectorBox: ConnectorBox = {
  stop,
  async run(c, method, input, ask) {
    let box = boxes.get(c.id)
    if (box && (box.sha !== c.sha || box.win.isDestroyed() || box.win.webContents.isCrashed())) { stop(c.id); box = undefined }
    if (!box) boxes.set(c.id, box = open(c.sha, c.script))
    const call = ++calls
    box.calls.set(call, ask)
    try {
      await Promise.race([box.ready, box.gone])
      return await Promise.race([box.win.webContents.executeJavaScript(`runConnector(${call}, ${JSON.stringify(method)}, ${JSON.stringify(input)})`), box.gone])
    } finally { box.calls.delete(call) }
  }
}
