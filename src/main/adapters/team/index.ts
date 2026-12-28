import type { TeamAdapter } from '../types'
import { square } from './square'

/** Add a team system: write one file like square.ts and list it here. */
export const teamAdapters: Record<string, TeamAdapter> = { square }
