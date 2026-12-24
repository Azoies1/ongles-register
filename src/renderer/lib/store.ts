import { useEffect, useState, useSyncExternalStore } from 'react'
/** Tiny shared state: enough for this app, no library. */
export function createStore<S extends object>(initial: S) {
  let state = initial
  const subs = new Set<() => void>()
  return {
    get: () => state,
    set(p: Partial<S>) { state = { ...state, ...p }; subs.forEach((f) => f()) },
    use<R>(pick: (s: S) => R): R { return useSyncExternalStore((f) => { subs.add(f); return () => { subs.delete(f) } }, () => pick(state)) }
  }
}
export function useDebounced<X>(value: X, ms = 200): X {
  const [v, set] = useState(value)
  useEffect(() => { const t = setTimeout(() => set(value), ms); return () => clearTimeout(t) }, [value, ms])
  return v
}
