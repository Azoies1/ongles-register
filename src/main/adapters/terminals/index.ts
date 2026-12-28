import { NotSentError, type AdapterEnv, type TerminalAdapter } from '../types'
import type { Ctx } from '../../context'
import { helcim } from './helcim'
import { configKey, connectorAdapter, installedConnector } from './connector'

export { NeedsPersonError } from './errors'

/** The person types the amount on the terminal, then records the card payment in the register. */
const manual: TerminalAdapter = {
  info: { id: 'manual', name: 'Manual / Manuel', fields: [] },
  automatic: false,
  start: async () => { throw new NotSentError('The amount is typed on the terminal.') },
  check: async () => ({ status: 'waiting' }),
  test: async () => 'Manual terminal: nothing to connect.'
}

export const terminals: Record<string, TerminalAdapter> = { manual, helcim }

export function terminalFor(ctx: Ctx, provider: string = ctx.settings().terminal.provider): { adapter: TerminalAdapter; env: AdapterEnv } {
  const added = Object.hasOwn(terminals, provider) ? null : installedConnector(ctx, provider)
  const id = added || Object.hasOwn(terminals, provider) ? provider : 'manual'
  const { terminal, language, store } = ctx.settings()
  const config = added ? Object.fromEntries(added.manifest.fields.filter((f) => !f.secret).map((f) => [f.key, terminal.config[configKey(id, f.key)] ?? ''])) : terminal.provider === id ? terminal.config : {}
  return {
    adapter: added ? connectorAdapter(ctx, added) : terminals[id],
    env: { config: { ...config, lang: language, currency: store.country === 'US' ? 'USD' : 'CAD' }, secret: (k) => ctx.secret(`terminal.${id}.${k}`), fetch: globalThis.fetch }
  }
}
