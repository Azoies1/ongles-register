import { useCallback, useEffect, useRef, useState } from 'react'
import type { ApiError, Channel, Events, In, Out, Result } from '@shared/api'
import { askManager, toast } from '../ui/overlays'
import { errText } from './i18n'
declare global { interface Window { register: { call(c: string, i: unknown, pin?: string): Promise<Result<unknown>>; on(cb: (e: string, p: unknown) => void): () => void } } }

export class CallError extends Error { constructor(public info: ApiError) { super(info.en) } }
/**
 * Call the main process. When a manager's OK is needed, this shows the PIN pad and retries by itself,
 * so screens never have to think about it. Rejects with CallError (code PERMISSION if declined).
 */
export async function call<C extends Channel>(channel: C, ...[input]: In<C> extends void ? [] : [In<C>]): Promise<Out<C>> {
  let r = (await window.register.call(channel, input)) as Result<Out<C>>
  let wrong = ''
  while (!r.ok && r.error.code === 'PERMISSION' && r.error.permission) {
    const pin = await askManager(wrong || errText(r.error))
    if (pin === null) throw new CallError({ ...r.error, permission: undefined })
    const next = (await window.register.call(channel, input, pin)) as Result<Out<C>>
    if (!next.ok && next.error.code === 'PERMISSION') { wrong = errText(next.error); continue }
    r = next
  }
  if (!r.ok) throw new CallError(r.error)
  return r.data
}
/** Show the problem as a message. Silent when the person cancelled a manager approval. */
export function showError(e: unknown): void {
  if (e instanceof CallError) { if (e.info.code !== 'PERMISSION') toast(errText(e.info), 'bad') } else { console.error(e); toast('Something went wrong / Une erreur est survenue', 'bad') }
}
/** For buttons: run, show any error, return undefined on failure. */
export async function attempt<X>(p: Promise<X>): Promise<X | undefined> { try { return await p } catch (e) { showError(e); return undefined } }

/** Load data for a screen; reloads when deps change. Keeps old data while reloading. */
export function useCall<C extends Channel>(channel: C, input: In<C>, deps: unknown[] = []): { data: Out<C> | undefined; error: ApiError | null; reload: () => void } {
  const [data, setData] = useState<Out<C>>(), [error, setError] = useState<ApiError | null>(null), [n, setN] = useState(0), seq = useRef(0)
  useEffect(() => {
    const me = ++seq.current
    ;(call as (c: C, i: unknown) => Promise<Out<C>>)(channel, input).then((d) => { if (me === seq.current) { setData(d); setError(null) } }, (e) => { if (me === seq.current && e instanceof CallError) setError(e.info) })
    // eslint-disable-next-line
  }, [channel, n, ...deps])
  return { data, error, reload: useCallback(() => setN((x) => x + 1), []) }
}
export function useEvent<E extends keyof Events>(name: E, cb: (p: Events[E]) => void): void {
  const ref = useRef(cb); ref.current = cb
  useEffect(() => window.register.on((e, p) => { if (e === name) ref.current(p as Events[E]) }), [name])
}
