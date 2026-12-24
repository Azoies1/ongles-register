import type { AppointmentAdapter } from '../types'
import { square } from './square'

/** Add a booking system: write one file like square.ts and list it here. */
export const appointmentAdapters: Record<string, AppointmentAdapter> = { square }
