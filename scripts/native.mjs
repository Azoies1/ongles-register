// Fetch the SQLite binary that matches Electron (not the system Node).
import { execFileSync } from 'node:child_process'
import { createRequire } from 'node:module'
import { dirname, join } from 'node:path'
const require = createRequire(import.meta.url)
const cwd = dirname(require.resolve('better-sqlite3/package.json'))
const target = require('electron/package.json').version
const bin = join(dirname(createRequire(join(cwd, 'x.js')).resolve('prebuild-install/package.json')), 'bin.js')
const arch = process.env.REGISTER_ARCH || process.arch, platform = process.env.REGISTER_PLATFORM || process.platform
execFileSync(process.execPath, [bin, '--runtime=electron', `--target=${target}`, `--arch=${arch}`, `--platform=${platform}`], { cwd, stdio: 'inherit' })
