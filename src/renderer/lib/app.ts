import type { ModuleId, Settings, Shift, Staff } from '@shared/types'
import { can, type Permission } from '@shared/permissions'
import { call } from './api'
import { setLang } from './i18n'
import { createStore } from './store'
interface AppState { ready: boolean; setupDone: boolean; practice: boolean; staff: Staff[]; session: Staff | null; settings: Settings; shift: Shift | null; route: ModuleId; params: Record<string, string> }
export const app = createStore<AppState>({ ready: false, setupDone: false, practice: false, staff: [], session: null, settings: undefined as never, shift: null, route: 'register', params: {} })
export function applySettings(s: Settings): void {
  setLang(s.language)
  const r = document.documentElement
  r.dataset.mode = s.appearance.mode
  r.style.setProperty('--accent', s.appearance.accent)
  r.style.setProperty('--on-accent', readableOn(s.appearance.accent))
  r.style.fontSize = `calc(clamp(16px, .94vw, 20px) * ${s.appearance.textScale})`
  document.title = s.store.name
  app.set({ settings: s })
}
/** Black or white, whichever is easier to read on this colour. */
export function readableOn(hex: string): string {
  const [r, g, b] = [1, 3, 5].map((i) => { const c = parseInt(hex.slice(i, i + 2), 16) / 255; return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4 })
  return 0.2126 * r + 0.7152 * g + 0.0722 * b > 0.36 ? '#16181d' : '#ffffff'
}
export async function boot(): Promise<void> {
  const s = await call('auth.state')
  applySettings(s.settings)
  app.set({ setupDone: s.setupDone, practice: s.practice, staff: s.staff, session: s.session, shift: s.session ? await call('shift.current') : null, ready: true })
}
export async function refreshShift(): Promise<void> { app.set({ shift: await call('shift.current') }) }
export async function refreshStaff(): Promise<void> { const { staff, session } = await call('auth.state'); app.set({ staff, session }) }
/** go('customers', { id }) opens a screen; screens read params with app.use(s => s.params) */
export const go = (route: ModuleId, params: Record<string, string> = {}): void => app.set({ route, params })
export const useSettings = (): Settings => app.use((s) => s.settings)
export const useCan = (p: Permission): boolean => can(app.use((s) => s.session)?.role, p)
