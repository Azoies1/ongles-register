// Adding and removing card terminal connectors. The rules for what they may do are in adapters/terminals.
import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { Script } from 'node:vm'
import type { Handlers } from '@shared/api'
import type { ConnectorInfo } from '@shared/types'
import { AppError, type Ctx } from '../context'
import { FILE, installedConnector, installedConnectors } from '../adapters/terminals/connector'
import { readManifest, scriptFor, shaOf } from '../adapters/terminals/standard'

/** The ones that came with the app, still not installed until the owner says so. */
function included(): string[] {
  const built = join(__dirname, '../../connectors'), dir = existsSync(built) ? built : join(process.cwd(), 'connectors')
  if (!existsSync(dir)) return []
  return readdirSync(dir).filter((f) => f.endsWith('.js')).sort().map((f) => readFileSync(join(dir, f), 'utf8'))
}

export function connectorsService(ctx: Ctx) {
  /** files the owner has looked at, waiting for a yes */
  const seen = new Map<string, string>()
  function info(code: string): ConnectorInfo {
    const manifest = readManifest(code), sha = shaOf(code), now = installedConnector(ctx, manifest.id)
    seen.set(sha, code)
    return { ...manifest, sha, installed: now?.sha === sha, update: !!now && now.sha !== sha }
  }
  function mayChange(): void {
    if (ctx.practice) throw new AppError('CONFLICT', 'Leave practice mode first, then change the card terminal.', 'Quittez d’abord le mode pratique, puis changez le terminal.')
    if (ctx.db.prepare("SELECT 1 FROM terminal_attempts WHERE status IN ('sending','waiting','unknown')").get()) throw new AppError('CONFLICT', 'A card payment is not finished. Finish it first.', 'Un paiement par carte n’est pas terminé. Terminez-le d’abord.')
  }
  const forget = (id: string): void => { ctx.db.prepare('DELETE FROM secrets WHERE key LIKE ?').run(`terminal.${id}.%`) }

  return {
    'connectors.list': () => {
      const files = included().map(info)
      return [...files, ...installedConnectors(ctx).filter((c) => !files.some((f) => f.id === c.manifest.id)).map((c) => info(c.code))]
    },
    'connectors.choose': async () => {
      const file = await ctx.platform.chooseFile('js')
      if (!file) return null
      try {
        const code = readFileSync(file, 'utf8'), found = info(code)
        new Script(scriptFor(code)) // only checks the spelling: nothing is run here
        return found
      } catch (e) {
        const why = e instanceof Error ? e.message : String(e)
        throw new AppError('INVALID', `That is not a terminal connector this register can use. Ask its author for help: ${why}`, `Ce n’est pas un connecteur de terminal utilisable par cette caisse. Demandez de l’aide à son auteur : ${why}`)
      }
    },
    'connectors.install': ({ sha }) => {
      mayChange()
      const code = seen.get(String(sha))
      if (!code) throw new AppError('NOT_FOUND', 'Choose the connector again.', 'Choisissez de nouveau le connecteur.')
      const m = readManifest(code), old = installedConnector(ctx, m.id)
      ctx.db.transaction(() => {
        // The keys were given for the old servers. A file that talks to others must ask for them again.
        if (!old || !m.hosts.every((h) => old.manifest.hosts.includes(h))) forget(m.id)
        ctx.db.prepare('INSERT INTO kv (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value').run(FILE + m.id, code)
        ctx.audit('connector.add', `${m.name} ${m.version}, ${m.author}, ${m.hosts.join(', ')}, ${sha.slice(0, 12)}`)
      })()
      ctx.platform.connectors.stop(m.id)
    },
    'connectors.remove': ({ id }) => {
      mayChange()
      const c = installedConnector(ctx, String(id))
      if (!c) throw new AppError('NOT_FOUND', 'That terminal was already removed.', 'Ce terminal a déjà été retiré.')
      const { terminal } = ctx.settings()
      ctx.db.transaction(() => {
        forget(id)
        ctx.db.prepare('DELETE FROM kv WHERE key = ?').run(FILE + id)
        ctx.audit('connector.remove', c.manifest.name)
        ctx.updateSettings({ terminal: { provider: terminal.provider === id ? 'manual' : terminal.provider, config: Object.fromEntries(Object.keys(terminal.config).filter((k) => k.startsWith(`${id}.`)).map((k) => [k, ''])) } })
      })()
      ctx.platform.connectors.stop(id)
    }
  } satisfies Pick<Handlers, 'connectors.list' | 'connectors.choose' | 'connectors.install' | 'connectors.remove'>
}
