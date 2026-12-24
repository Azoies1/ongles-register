// Run vitest inside Electron's Node so the SQLite binary is the one we ship.
import { spawnSync } from 'node:child_process'
import { createRequire } from 'node:module'
const require = createRequire(import.meta.url)
const env = { ...process.env, ELECTRON_RUN_AS_NODE: '1' }
delete env.NODE_OPTIONS
const r = spawnSync(require('electron'), ['node_modules/vitest/vitest.mjs', 'run', ...process.argv.slice(2)], { stdio: 'inherit', env })
process.exit(r.status ?? 1)
