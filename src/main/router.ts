import type { Channel, Handlers, Result } from '@shared/api'
import type { Staff } from '@shared/types'
import { can, channelAccess } from '@shared/permissions'
import { AppError, type Ctx } from './context'
import { authService, verifyManagerPin } from './services/auth'
import { catalogService } from './services/catalog'
import { customersService } from './services/customers'
import { ticketsService } from './services/tickets'
import { checkoutService } from './services/checkout'
import { salesService } from './services/sales'
import { refundsService } from './services/refunds'
import { giftcardsService } from './services/giftcards'
import { shiftsService } from './services/shifts'
import { reportsService } from './services/reports'
import { printingService } from './services/printing'
import { appointmentsService } from './services/appointments'
import { teamService } from './services/team'
import { websiteService } from './services/website'
import { systemService } from './services/system'
import { updatesService } from './services/updates'

/** Each service owns some channels; TypeScript refuses to build if any channel is missing. */
export function createHandlers(ctx: Ctx): Handlers {
  return {
    ...authService(ctx), ...catalogService(ctx), ...customersService(ctx), ...ticketsService(ctx), ...checkoutService(ctx), ...salesService(ctx), ...refundsService(ctx),
    ...giftcardsService(ctx), ...shiftsService(ctx), ...reportsService(ctx), ...printingService(ctx), ...appointmentsService(ctx), ...teamService(ctx), ...websiteService(ctx), ...systemService(ctx), ...updatesService(ctx)
  }
}
/** The single door between screens and data: checks permission, runs the handler, never leaks a raw error. */
export function createRouter(ctx: Ctx, handlers = createHandlers(ctx)) {
  return async (channel: string, input: unknown, pin?: string): Promise<Result<unknown>> => {
    try {
      if (!Object.hasOwn(channelAccess, channel)) throw new AppError('NOT_FOUND', 'Unknown action.', 'Action inconnue.')
      const c = channel as Channel, need = channelAccess[c]
      let approver: Staff | null = null
      if (need === 'setup') { if (ctx.settings().setupDone) throw new AppError('CONFLICT', 'Setup is already done.', 'La configuration est déjà faite.') }
      else if (need !== 'public') {
        const me = ctx.actor()
        if (pin) approver = verifyManagerPin(ctx, pin)
        if (!can(me.role, need) && !can(approver?.role, need)) throw new AppError('PERMISSION', 'A manager needs to approve this.', 'Un gérant doit approuver cette action.', need)
      }
      // Set right before the synchronous part of the handler starts, cleared right after, so an
      // approval can never leak into another call that is running at the same time.
      ctx.approvedBy = approver
      let out: unknown
      try { out = (handlers[c] as (i: unknown) => unknown)(input) } finally { ctx.approvedBy = null }
      return { ok: true, data: await out }
    } catch (e) {
      if (e instanceof AppError) return { ok: false, error: { code: e.code, en: e.en, fr: e.fr, permission: e.permission } }
      console.error(channel, e)
      return { ok: false, error: { code: 'INTERNAL', en: 'Something went wrong. Nothing was lost — please try again.', fr: 'Une erreur est survenue. Rien n’a été perdu — veuillez réessayer.' } }
    }
  }
}
