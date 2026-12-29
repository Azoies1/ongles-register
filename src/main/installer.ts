// Replacing the app itself on a Mac. electron's own updater needs a paid Apple certificate; this does not.
// The data folder is never touched here.
import { execFile, spawn } from 'node:child_process'
import { accessSync, constants, existsSync, readdirSync } from 'node:fs'
import { mkdir } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { promisify } from 'node:util'
import { AppError } from './context'

const run = promisify(execFile)
/** …/Register.app/Contents/MacOS/Register → …/Register.app */
export const bundleOf = (execPath: string): string => dirname(dirname(dirname(execPath)))

/** Why the app cannot replace itself, or null when it can. */
export function blocked(bundle: string, packaged: boolean): AppError | null {
  if (process.platform !== 'darwin' || !packaged) return new AppError('INVALID', 'Updating from here only works in the installed Mac app.', 'La mise à jour se fait seulement dans l’application Mac installée.')
  try {
    if (bundle.includes('/AppTranslocation/')) throw new Error('run from the downloads folder')
    accessSync(bundle, constants.W_OK); accessSync(dirname(bundle), constants.W_OK)
    return null
  } catch { return new AppError('INVALID', 'Drag Register into the Applications folder, open it from there, then try again.', 'Glissez Register dans le dossier Applications, ouvrez-la à partir de là, puis réessayez.') }
}

/** Not node's rm: inside Electron it takes app.asar for a folder, stops halfway, and leaves half an app behind. */
export const removeApp = async (path: string): Promise<void> => { await run('/bin/rm', ['-rf', path]) }
/** Every part the app needs to open. Checked before the working app gives up its place. Listed by folder, because asking about app.asar itself is unreliable inside Electron. */
export function isWhole(app: string): boolean {
  const has = (dir: string, name = ''): boolean => readdirSync(join(app, 'Contents', dir)).some((n) => n.startsWith(name))
  try { return has('', 'Info.plist') && has('MacOS') && has('Frameworks') && has('Resources', 'app.asar') } catch { return false }
}

/** Unzip into the new folder `dir` and make sure it really is this app. */
export async function unpack(zip: string, dir: string, appId: string): Promise<{ app: string; version: string }> {
  const bad = new AppError('INVALID', 'That file is not an update for this register.', 'Ce fichier n’est pas une mise à jour de cette caisse.')
  await mkdir(dir, { recursive: true })
  try {
    await run('/usr/bin/ditto', ['-xk', zip, dir])
    const name = readdirSync(dir).find((n) => n.endsWith('.app'))
    if (!name) throw bad
    const app = join(dir, name)
    const { stdout } = await run('/usr/bin/plutil', ['-convert', 'json', '-o', '-', join(app, 'Contents/Info.plist')])
    const info = JSON.parse(stdout) as Record<string, string>
    if (info.CFBundleIdentifier !== appId || !existsSync(join(app, 'Contents/MacOS', info.CFBundleExecutable)) || !isWhole(app)) throw bad
    return { app, version: info.CFBundleShortVersionString }
  } catch (e) { console.error('unpack', e); throw bad }
}

/**
 * Runs after the register has closed. The new app is first moved next to the old one, so the swap itself is
 * two renames; if the second fails, the old app goes back. The old app is kept in the data folder.
 */
export const SWAP = `
pid=$1; app=$2; new=$3; keep=$4; opener=$5
next="$(dirname "$app")/.register-new.app"; old="$(dirname "$app")/.register-old.app"
n=0; while kill -0 "$pid" 2>/dev/null; do n=$((n+1)); [ $n -gt 300 ] && exit 1; sleep 0.1; done
rm -rf "$next" "$old"
if mv "$new" "$next" && mv "$app" "$old"; then
  if mv "$next" "$app"; then rm -rf "$keep"; mv "$old" "$keep"; else mv "$old" "$app"; fi
fi
"$opener" "$app"
`
export function swapAfterExit(bundle: string, app: string, keep: string, opener = '/usr/bin/open', pid = process.pid): void {
  spawn('/bin/sh', ['-c', SWAP, 'sh', String(pid), bundle, app, keep, opener], { detached: true, stdio: 'ignore' }).unref()
}
