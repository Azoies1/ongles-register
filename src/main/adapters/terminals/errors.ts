/** check() found something only a person can sort out: asking again will not help. */
export class NeedsPersonError extends Error {}

/** These mean the request certainly did not leave. Anything else is "unknown". */
const NEVER_SENT = ['ENOTFOUND', 'ECONNREFUSED', 'EAI_AGAIN', 'ENETUNREACH']
export function neverSent(e: unknown): boolean {
  const cause = (e as { cause?: { code?: string; errors?: { code?: string }[] } } | null)?.cause
  if (!cause) return false
  if (cause.code && NEVER_SENT.includes(cause.code)) return true
  return !!cause.errors?.length && cause.errors.every((x) => NEVER_SENT.includes(x.code ?? ''))
}
