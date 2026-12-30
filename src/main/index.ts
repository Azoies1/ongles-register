// The Electron host: opens the data, shows the window, and passes calls to the router.
import { app, BrowserWindow, dialog, ipcMain, Menu, powerSaveBlocker, safeStorage, screen, session } from 'electron'
import { copyFileSync, existsSync, mkdirSync, readdirSync, renameSync, rmSync } from 'node:fs'
import { writeFile } from 'node:fs/promises'
import { extname, join } from 'node:path'
import { build, repository } from '../../package.json'
import { AppError, createContext, type Ctx, type Platform, type SecretBox } from './context'
import { openDb, type DB } from './db'
import { createRouter } from './router'
import { PRACTICE_MARKER, seedPractice } from './services/auth'
import { applyPendingRestore, copyBeforeUpdate, startBackups } from './services/system'
import { startUpdates, takePending } from './services/updates'
import { blocked, bundleOf, swapAfterExit, unpack } from './installer'
import { recoverAttempts } from './services/checkout'
import { recoverRefunds } from './services/refunds'
import { cardBusy } from './services/tickets'
import { startAppointmentSync } from './services/appointments'
import { startTeamSync } from './services/team'
import { startWebsite } from './services/website'
import { fit, readPlace, savePlace } from './window'

// Tests point the register at a throw-away folder (and get their own single-instance lock).
const override = process.env.REGISTER_DATA_DIR
if (override) app.setPath('userData', join(override, 'electron'))

let win: BrowserWindow | null = null
let ctx: Ctx | null = null
let rememberWindow = (): void => {}
const stops: (() => void)[] = []

function closeData(): void {
  stops.splice(0).forEach((stop) => stop())
  try { ctx?.db.close() } catch (e) { console.error('closing', e) }
  ctx = null
}

// ---------- platform ----------
const secretBox: SecretBox = {
  encrypt(s) {
    if (!safeStorage.isEncryptionAvailable())
      throw new AppError('INTERNAL', 'This computer cannot protect the key right now, so it was not saved. Restart the computer and try again.', 'Cet ordinateur ne peut pas protéger la clé pour le moment; elle n’a pas été enregistrée. Redémarrez l’ordinateur et réessayez.')
    return safeStorage.encryptString(s)
  },
  decrypt: (b) => safeStorage.decryptString(b)
}

function makePlatform(dataDir: string): Platform {
  return {
    dataDir, secretBox, version: app.getVersion(),
    async saveFile(defaultName, content) {
      const r = await dialog.showSaveDialog(win!, { defaultPath: join(app.getPath('documents'), defaultName), filters: [{ name: extname(defaultName).slice(1).toUpperCase(), extensions: [extname(defaultName).slice(1)] }] })
      if (r.canceled || !r.filePath) return null
      try { await writeFile(r.filePath, content, 'utf8') } catch {
        throw new AppError('INVALID', 'The file could not be saved there. Choose another folder.', 'Impossible d’enregistrer le fichier à cet endroit. Choisissez un autre dossier.')
      }
      return r.filePath
    },
    async chooseFile(ext) {
      const r = await dialog.showOpenDialog(win!, { properties: ['openFile'], filters: [{ name: ext.toUpperCase(), extensions: [ext] }] })
      return r.canceled ? null : (r.filePaths[0] ?? null)
    },
    updateSource: repository,
    installer: { blocked: () => blocked(bundleOf(process.execPath), app.isPackaged), unpack: (zip, dir) => unpack(zip, dir, build.appId) },
    async chooseFolder() {
      const r = await dialog.showOpenDialog(win!, { properties: ['openDirectory', 'createDirectory'] })
      return r.canceled ? null : (r.filePaths[0] ?? null)
    },
    // a short delay lets the screen receive the answer to the call that asked for this
    restart: () => { setTimeout(() => { rememberWindow(); closeData(); app.relaunch(); app.exit(0) }, 100) },
    quit: () => { setImmediate(() => app.quit()) }
  }
}

// ---------- opening the data ----------
const isDamaged = (e: unknown): boolean =>
  (e as Error)?.message === 'DATABASE_DAMAGED' || /^SQLITE_(CORRUPT|NOTADB)/.test(String((e as { code?: string })?.code))
const stamp = (): string => new Date().toISOString().replace(/[:.]/g, '-')
const dbFiles = (path: string): string[] => ['', '-wal', '-shm'].map((x) => path + x)
/** A damaged file is renamed, never deleted. */
function setAside(path: string): void {
  const aside = path.replace(/\.db$/, `.damaged-${stamp()}.db`)
  dbFiles(path).forEach((f, i) => { if (existsSync(f)) renameSync(f, dbFiles(aside)[i]) })
}

/** The newest backup that opens cleanly, copied next to the live file. */
function goodBackup(dataDir: string): { copy: string; name: string } | null {
  const dir = join(dataDir, 'backups')
  const names = existsSync(dir) ? readdirSync(dir).filter((n) => /^register-\d{8}-\d{6}(-\d+)?\.db$/.test(n)).sort((a, b) => b.localeCompare(a, 'en', { numeric: true })) : []
  const copy = join(dataDir, 'register.restoring.db')
  for (const name of names) {
    dbFiles(copy).forEach((f) => rmSync(f, { force: true }))
    try {
      copyFileSync(join(dir, name), copy)
      openDb(copy).close()
      return { copy, name }
    } catch (e) { console.error('backup not usable', name, e) }
  }
  dbFiles(copy).forEach((f) => rmSync(f, { force: true }))
  return null
}

/** Returns null when the person chose to quit. */
function openRegister(dataDir: string): DB | null {
  const path = join(dataDir, 'register.db')
  try { return openDb(path) } catch (e) {
    if (!isDamaged(e)) throw e
    const found = goodBackup(dataDir)
    const m = found && /(\d{4})(\d\d)(\d\d)-(\d\d)(\d\d)/.exec(found.name)
    const choice = dialog.showMessageBoxSync({
      type: 'error',
      message: 'The register’s data file is damaged.\nLe fichier de données de la caisse est endommagé.',
      detail: found && m
        ? `A backup from ${m[1]}-${m[2]}-${m[3]} at ${m[4]}:${m[5]} can be used. Sales made after that time will be missing. The damaged file is kept.\n\nUne sauvegarde du ${m[1]}-${m[2]}-${m[3]} à ${m[4]} h ${m[5]} peut être utilisée. Les ventes faites après ce moment seront absentes. Le fichier endommagé est conservé.`
        : `No usable backup was found on this computer. Nothing was deleted. Ask the person who set up the register for help.\n\nAucune sauvegarde utilisable n’a été trouvée sur cet ordinateur. Rien n’a été effacé. Demandez de l’aide à la personne qui a installé la caisse.\n\n${path}`,
      buttons: found ? ['Quit / Quitter', 'Use the backup / Utiliser la sauvegarde'] : ['Quit / Quitter'],
      defaultId: 0, cancelId: 0
    })
    if (!found || choice !== 1) return null
    setAside(path)
    renameSync(found.copy, path)
    return openDb(path)
  }
}

function openStore(dataDir: string, platform: Platform): Ctx | null {
  const emit: Ctx['emit'] = (name, payload) => { if (win && !win.isDestroyed()) win.webContents.send('event', name, payload) }
  const marker = join(dataDir, PRACTICE_MARKER)
  if (existsSync(marker)) {
    const path = join(dataDir, 'practice.db')
    let db: DB
    try { db = openDb(path) } catch (e) {
      if (!isDamaged(e)) throw e
      setAside(path)
      db = openDb(path)
    }
    const practice = createContext(db, platform, { practice: true, emit })
    if (practice.settings().setupDone) return practice
    const realDb = openRegister(dataDir)
    if (!realDb) { db.close(); return null }
    const real = createContext(realDb, platform)
    const ready = real.settings().setupDone
    if (ready) seedPractice(real, practice)
    realDb.close()
    if (ready) return practice
    db.close()
    rmSync(marker)
  }
  const db = openRegister(dataDir)
  return db && createContext(db, platform, { emit })
}

// ---------- window ----------
function quitAnyway(): boolean {
  if (!ctx || !cardBusy(ctx)) return true
  const fr = ctx.settings().language === 'fr'
  return dialog.showMessageBoxSync(win!, {
    type: 'warning',
    message: fr ? 'Un paiement ou un remboursement par carte n’est pas terminé.' : 'A card payment or refund is not finished.',
    detail: fr ? 'Vérifiez le terminal. La caisse vous le rappellera à la prochaine ouverture.' : 'Check the card terminal. The register will remind you the next time it opens.',
    buttons: fr ? ['Rester', 'Quitter quand même'] : ['Stay', 'Quit anyway'],
    defaultId: 0, cancelId: 0
  }) === 1
}

function createWindow(dataDir: string): void {
  const last = readPlace(dataDir)
  const w = new BrowserWindow({
    width: 1280, height: 800, ...(last && fit(last.box, screen.getDisplayMatching(last.box).workArea)), minWidth: 1100, minHeight: 700, show: false, backgroundColor: '#eef0f3',
    webPreferences: { preload: join(__dirname, '../preload/index.cjs'), contextIsolation: true, sandbox: true, nodeIntegration: false, spellcheck: false }
  })
  win = w
  w.once('ready-to-show', () => { w.show(); if (last?.fullScreen) w.setFullScreen(true) })

  // Saved shortly after each change as well as on closing, so a power cut does not lose it.
  let box = w.getBounds(), timer: NodeJS.Timeout | undefined
  rememberWindow = () => {
    clearTimeout(timer)
    if (w.isDestroyed()) return
    const fullScreen = w.isFullScreen()
    if (!fullScreen) box = w.getBounds() // in full screen, keep the size to go back to
    savePlace(dataDir, { box, fullScreen })
  }
  const changed = (): void => { clearTimeout(timer); timer = setTimeout(rememberWindow, 1000) }
  w.on('resize', changed); w.on('move', changed); w.on('enter-full-screen', changed); w.on('leave-full-screen', changed)

  w.on('close', (e) => { if (quitAnyway()) rememberWindow(); else e.preventDefault() })
  w.on('closed', () => { win = null })
  w.webContents.setWindowOpenHandler(() => ({ action: 'deny' }))
  w.webContents.on('will-navigate', (e, url) => { if (url !== w.webContents.getURL()) e.preventDefault() })
  w.webContents.on('render-process-gone', () => { if (!w.isDestroyed()) w.reload() })
  const dev = !app.isPackaged && process.env.ELECTRON_RENDERER_URL
  void (dev ? w.loadURL(dev) : w.loadFile(join(__dirname, '../renderer/index.html')))
}

function start(): void {
  const dataDir = override || join(app.getPath('userData'), 'data')
  mkdirSync(dataDir, { recursive: true })
  const update = !blocked(bundleOf(process.execPath), app.isPackaged) && takePending(dataDir, app.getVersion())
  if (update) {
    try {
      copyBeforeUpdate(dataDir)
      swapAfterExit(bundleOf(process.execPath), update.app, join(dataDir, 'updates', 'previous.app'))
      return app.exit(0) // the new version opens by itself a moment later
    } catch (e) { console.error('update skipped', e) }
  }
  applyPendingRestore(dataDir)
  ctx = openStore(dataDir, makePlatform(dataDir))
  if (!ctx) return app.quit()

  const router = createRouter(ctx)
  ipcMain.handle('api', (event, channel: string, input: unknown, pin?: string) => {
    if (!win || event.sender !== win.webContents || event.senderFrame?.parent !== null) throw new Error('Not allowed')
    return router(channel, input, pin)
  })
  session.defaultSession.setPermissionRequestHandler((_wc, _permission, done) => done(false))
  session.defaultSession.setPermissionCheckHandler(() => false)
  Menu.setApplicationMenu(Menu.buildFromTemplate([
    { label: app.name, submenu: [{ role: 'quit' }] },
    { role: 'editMenu' },
    { label: 'View', submenu: [{ role: 'resetZoom' }, { role: 'zoomIn' }, { role: 'zoomOut' }, { type: 'separator' }, { role: 'togglefullscreen' }] }
  ]))
  createWindow(dataDir)
  powerSaveBlocker.start('prevent-display-sleep')

  recoverAttempts(ctx).catch((e) => console.error('recover', e))
  recoverRefunds(ctx).catch((e) => console.error('recover', e))
  stops.push(startUpdates(ctx))
  // Practice mode has no keys and must never touch the real backups.
  if (!ctx.practice) stops.push(startAppointmentSync(ctx), startTeamSync(ctx), startWebsite(ctx), startBackups(ctx))
}

if (!app.requestSingleInstanceLock()) app.quit()
else {
  app.on('second-instance', () => { if (win) { if (win.isMinimized()) win.restore(); win.focus() } })
  app.on('window-all-closed', () => app.quit())
  app.on('will-quit', closeData)
  app.whenReady().then(start).catch((e: Error) => {
    console.error(e)
    dialog.showErrorBox('The register could not start / La caisse n’a pas pu démarrer', `${e.message}\n\nNothing was erased. Restart the computer and try again.\nRien n’a été effacé. Redémarrez l’ordinateur et réessayez.`)
    app.quit()
  })
}
