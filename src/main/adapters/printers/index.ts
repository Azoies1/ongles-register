import { execFile } from 'node:child_process'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { connect } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { Settings } from '@shared/types'

export type PrinterProblem = 'none' | 'config' | 'unreachable' | 'missing' | 'refused' | 'stopped' | 'unknown-uri'
export class PrinterError extends Error {
  constructor(public problem: PrinterProblem, detail = '') { super(detail || problem) }
}
export const USB_QUEUE = 'RegisterReceipt'

export async function send(settings: Settings, bytes: Buffer): Promise<void> {
  const p = settings.printer
  if (p.driver === 'network') return sendNetwork(p.host.trim(), p.port, bytes)
  if (p.driver === 'usb') return sendUsb(p.queue, bytes)
  throw new PrinterError('none')
}

function sendNetwork(host: string, port: number, bytes: Buffer): Promise<void> {
  if (!host || !Number.isInteger(port) || port < 1 || port > 65535) return Promise.reject(new PrinterError('config'))
  return new Promise((resolve, reject) => {
    const socket = connect({ host, port })
    let done = false, flushed = false
    const finish = (error?: Error): void => {
      if (done) return
      done = true
      clearTimeout(timer)
      socket.destroy()
      if (error) reject(new PrinterError('unreachable', error.message))
      else resolve()
    }
    let timer = setTimeout(() => finish(new Error('connect timeout')), 3000)
    socket.on('error', (e) => finish(e))
    socket.once('connect', () => {
      clearTimeout(timer)
      timer = setTimeout(() => finish(new Error('send timeout')), 10_000)
      socket.end(bytes, () => {
        flushed = true
        // Most printers close their side at once; do not wait for the ones that do not.
        clearTimeout(timer)
        timer = setTimeout(() => finish(), 1000)
      })
    })
    socket.on('close', () => finish(flushed ? undefined : new Error('closed early')))
    socket.resume()
  })
}

/** Never through a shell. lpinfo and lpadmin are in /usr/sbin on macOS. */
function run(command: string, args: string[]): Promise<string> {
  const env = { ...process.env, PATH: `${process.env.PATH ?? '/usr/bin:/bin'}:/usr/sbin:/sbin`, LC_ALL: 'C' }
  return new Promise((resolve, reject) => {
    execFile(command, args, { env, timeout: 15_000 }, (error, stdout, stderr) => {
      if (!error) return resolve(String(stdout))
      reject(new PrinterError((error as NodeJS.ErrnoException).code === 'ENOENT' ? 'missing' : 'refused', String(stderr || error.message).trim()))
    })
  })
}

async function sendUsb(queue: string, bytes: Buffer): Promise<void> {
  if (!/^[A-Za-z0-9_.-]+$/.test(queue) || queue.startsWith('-')) throw new PrinterError('config')
  // lp happily accepts jobs for a stopped queue and prints them much later, drawer kick included.
  const state = await run('lpstat', ['-p', queue]).catch((e: PrinterError) => { if (e.problem === 'refused') throw new PrinterError('config', e.message); return '' })
  if (/\bdisabled\b/i.test(state)) throw new PrinterError('stopped')
  const dir = await mkdtemp(join(tmpdir(), 'receipt-'))
  try {
    const file = join(dir, 'job.bin')
    await writeFile(file, bytes)
    await run('lp', ['-d', queue, '-o', 'raw', file])
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
}

const usbName = (uri: string): string => {
  const path = uri.slice('usb://'.length).split('?')[0]
  try { return decodeURIComponent(path).replace(/\//g, ' ') } catch { return path }
}

export async function discover(): Promise<{ queues: string[]; usb: { uri: string; name: string }[] }> {
  const queues = await run('lpstat', ['-e'])
    .then((out) => out.split('\n').map((l) => l.trim()).filter(Boolean))
    .catch(() => run('lpstat', ['-p']).then((out) => [...out.matchAll(/^printer (\S+)/gm)].map((m) => m[1])).catch(() => []))
  const usb = await run('lpinfo', ['-v'])
    .then((out) => out.split('\n').map((l) => l.trim()).filter((l) => l.startsWith('direct usb://')).map((l) => l.slice('direct '.length)).map((uri) => ({ uri, name: usbName(uri) })))
    .catch(() => [])
  return { queues, usb }
}

/** Creates a raw queue for one of the USB printers the computer itself reports. */
export async function setupUsb(uri: string): Promise<string> {
  const found = await discover()
  if (!found.usb.some((u) => u.uri === uri)) throw new PrinterError('unknown-uri')
  await run('lpadmin', ['-p', USB_QUEUE, '-E', '-v', uri, '-m', 'raw'])
  return USB_QUEUE
}
