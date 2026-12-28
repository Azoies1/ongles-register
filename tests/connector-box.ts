import { createContext, Script } from 'node:vm'
import type { ConnectorBox } from '../src/main/context'

/** Runs a connector like the app does, but in plain Node. The real locked window is tested in scripts/e2e.mjs. */
export function nodeBox(): ConnectorBox & { stopped: string[] } {
  const live = new Map<string, { sha: string; scope: Record<string, unknown> }>(), stopped: string[] = []
  return {
    stopped,
    stop: (id) => { live.delete(id); stopped.push(id) },
    async run(c, method, input, ask) {
      let one = live.get(c.id)
      if (one?.sha !== c.sha) {
        const asks = new Map<number, typeof ask>()
        const scope = createContext({ bridge: { ask: async (n: number, what: string, a: unknown, b: unknown) => structuredClone(await asks.get(n)!(what, a, b)) }, crypto, URLSearchParams, TextEncoder, asks, calls: 0 })
        new Script(c.script).runInContext(scope)
        live.set(c.id, one = { sha: c.sha, scope })
      }
      const n = one.scope.calls = (one.scope.calls as number) + 1
      ;(one.scope.asks as Map<number, typeof ask>).set(n, ask)
      return (one.scope.runConnector as (...a: unknown[]) => Promise<unknown>)(n, method, JSON.parse(JSON.stringify(input)))
    }
  }
}
