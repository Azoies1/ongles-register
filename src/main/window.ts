// Where the window was when the register last closed. Kept as a small file in the data folder.
import { readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

export interface Box { x: number; y: number; width: number; height: number }
export interface Place { box: Box; fullScreen: boolean }

const file = (dataDir: string): string => join(dataDir, 'window.json')

/** null the first time, or when the file cannot be used. */
export function readPlace(dataDir: string): Place | null {
  try {
    const { box: { x, y, width, height }, fullScreen } = JSON.parse(readFileSync(file(dataDir), 'utf8')) as Place
    return [x, y, width, height].every(Number.isInteger) ? { box: { x, y, width, height }, fullScreen: fullScreen === true } : null
  } catch { return null }
}

/** Losing the window's place must never stop the register. */
export function savePlace(dataDir: string, place: Place): void {
  try { writeFileSync(file(dataDir), JSON.stringify(place)) } catch (e) { console.error('window place', e) }
}

/** Moved, and made smaller if needed, so that all of it is on the screen. */
export function fit(box: Box, screen: Box): Box {
  const width = Math.min(box.width, screen.width), height = Math.min(box.height, screen.height)
  return {
    x: Math.max(screen.x, Math.min(box.x, screen.x + screen.width - width)),
    y: Math.max(screen.y, Math.min(box.y, screen.y + screen.height - height)),
    width, height
  }
}
