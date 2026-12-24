import type { Handlers } from '@shared/api'
import type { PrintResult } from '@shared/types'
import { AppError, type Ctx } from '../context'
import { discover, PrinterError, send, setupUsb, type PrinterProblem } from '../adapters/printers'
import { EscPos } from '../adapters/printers/escpos'
import { receiptBytes, reportBytes, shiftBytes, testBytes } from '../adapters/printers/layout'
import { loadSale } from './sales'
import { shiftReport } from './shifts'
import { runReport } from './reports'
import { giftBalance } from './giftcards'

const problems: Record<PrinterProblem, [string, string]> = {
  none: ['No receipt printer is set up yet. The owner can add one in Settings.', 'Aucune imprimante à reçus n’est configurée. Le propriétaire peut en ajouter une dans les Réglages.'],
  config: ['The printer settings are not complete or the printer is no longer known to this computer. Check the printer in Settings.', 'Les réglages de l’imprimante sont incomplets ou l’ordinateur ne la reconnaît plus. Vérifiez l’imprimante dans les Réglages.'],
  unreachable: ['The printer did not answer. Check that it is turned on, has paper, the lid is closed and its network cable is plugged in, then try again.', 'L’imprimante ne répond pas. Vérifiez qu’elle est allumée, qu’il y a du papier, que le couvercle est fermé et que le câble réseau est branché, puis réessayez.'],
  missing: ['This computer is missing its printing tools. Connect the printer with a network cable and choose "network" in Settings.', 'Les outils d’impression manquent sur cet ordinateur. Branchez l’imprimante avec un câble réseau et choisissez « réseau » dans les Réglages.'],
  refused: ['The computer refused to print. Check that the printer is on and plugged in. If it keeps happening, use a network cable and choose "network" in Settings.', 'L’ordinateur a refusé d’imprimer. Vérifiez que l’imprimante est allumée et branchée. Si cela continue, utilisez un câble réseau et choisissez « réseau » dans les Réglages.'],
  stopped: ['The printer is paused on this computer. Check that it is on and plugged in, then in System Preferences › Printers & Scanners open its queue and press Resume.', 'L’imprimante est en pause sur cet ordinateur. Vérifiez qu’elle est allumée et branchée, puis dans Préférences Système › Imprimantes et scanners, ouvrez sa file et appuyez sur Reprendre.'],
  'unknown-uri': ['That USB printer is not there anymore. Check the cable, turn it on, and search again.', 'Cette imprimante USB n’est plus là. Vérifiez le câble, allumez-la et cherchez de nouveau.']
}

const text = (ctx: Ctx, en: string, fr: string): string => (ctx.settings().language === 'fr' ? fr : en)
function failure(ctx: Ctx, error: unknown): PrintResult {
  if (!(error instanceof PrinterError)) console.error('print', error)
  return { ok: false, message: text(ctx, ...problems[error instanceof PrinterError ? error.problem : 'refused']) }
}

/** One job at a time, so two receipts never come out mixed together. */
let queue: Promise<unknown> = Promise.resolve()
function print(ctx: Ctx, bytes: Buffer): Promise<PrintResult> {
  const settings = ctx.settings()
  const job = queue.then(async (): Promise<PrintResult> => {
    try {
      await send(settings, bytes)
      return { ok: true, message: text(ctx, 'Sent to the printer.', 'Envoyé à l’imprimante.') }
    } catch (e) {
      return failure(ctx, e)
    }
  })
  queue = job
  return job
}

export async function printReceipt(ctx: Ctx, saleId: string): Promise<PrintResult> {
  const sale = await loadSale(ctx, saleId)
  const giftBalances: Record<string, number> = {}
  for (const code of [...sale.lines.map((l) => l.giftCode), ...sale.payments.map((p) => p.giftCode)]) {
    if (!code) continue
    try {
      const balance: unknown = await giftBalance(ctx, code)
      if (typeof balance === 'number') giftBalances[code] = balance
    } catch { /* print without the balance */ }
  }
  const key = `printed:${saleId}`
  const reprint = !!ctx.db.prepare('SELECT 1 FROM kv WHERE key = ?').get(key)
  const result = await print(ctx, receiptBytes(sale, ctx.settings(), { reprint, practice: ctx.practice, giftBalances }))
  if (result.ok) ctx.db.prepare('INSERT OR IGNORE INTO kv (key, value) VALUES (?, ?)').run(key, ctx.now())
  return result
}

export function kickDrawer(ctx: Ctx): Promise<PrintResult> {
  if (ctx.practice) return Promise.resolve({ ok: true, message: text(ctx, 'Practice mode: the drawer stays closed.', 'Mode pratique : le tiroir reste fermé.') })
  const p = ctx.settings().printer
  return print(ctx, new EscPos(p).drawer(p.drawerPin).build())
}

export function printingService(ctx: Ctx) {
  return {
    'print.receipt': ({ saleId }) => printReceipt(ctx, saleId),
    'print.shift': async ({ shiftId }) => print(ctx, shiftBytes(await shiftReport(ctx, shiftId), ctx.settings(), ctx.practice)),
    'print.report': async ({ from, to }) => print(ctx, reportBytes(await runReport(ctx, { from, to }), ctx.settings(), ctx.practice)),
    'print.test': () => print(ctx, testBytes(ctx.settings())),
    'printer.discover': () => discover(),
    'printer.setupUsb': async ({ uri }) => {
      if (ctx.practice) throw new AppError('CONFLICT', 'Leave practice mode to set up the printer.', 'Quittez le mode pratique pour configurer l’imprimante.')
      ctx.audit('printer.setup', uri)
      try {
        ctx.updateSettings({ printer: { driver: 'usb', queue: await setupUsb(uri) } })
      } catch (e) {
        if (e instanceof PrinterError && e.problem === 'refused') {
          console.error('lpadmin', e.message)
          return { ok: false, message: text(ctx, 'This Mac would not add the USB printer. Plug the printer into your router with a network cable, then choose "network" in Settings and type its address.', 'Ce Mac n’a pas voulu ajouter l’imprimante USB. Branchez l’imprimante à votre routeur avec un câble réseau, puis choisissez « réseau » dans les Réglages et entrez son adresse.') }
        }
        return failure(ctx, e)
      }
      return { ok: true, message: text(ctx, 'USB printer ready. Print a test page to check it.', 'Imprimante USB prête. Imprimez une page d’essai pour vérifier.') }
    },
    'drawer.open': ({ reason }) => {
      ctx.audit('drawer.open', reason)
      return kickDrawer(ctx)
    }
  } satisfies Pick<Handlers, 'print.receipt' | 'print.shift' | 'print.report' | 'print.test' | 'printer.discover' | 'printer.setupUsb' | 'drawer.open'>
}
