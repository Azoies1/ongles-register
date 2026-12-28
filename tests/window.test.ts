import { expect, it } from 'vitest'
import { mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fit, readPlace, savePlace } from '../src/main/window'

const screen = { x: 0, y: 25, width: 1920, height: 1055 }

it('remembers the window, and starts fresh when the file is missing or unreadable', () => {
  const dir = mkdtempSync(join(tmpdir(), 'register-'))
  expect(readPlace(dir)).toBeNull()
  const place = { box: { x: -300, y: 40, width: 1200, height: 750 }, fullScreen: true }
  savePlace(dir, place)
  expect(readPlace(dir)).toEqual(place)
  for (const bad of ['', '{"box":', 'null', '{"box":{"x":1,"y":null,"width":5,"height":5}}']) {
    writeFileSync(join(dir, 'window.json'), bad)
    expect(readPlace(dir)).toBeNull()
  }
  expect(() => savePlace(join(dir, 'missing'), place)).not.toThrow()
})

it('leaves a visible window alone and brings a lost one back', () => {
  const box = { x: 200, y: 100, width: 1200, height: 750 }
  expect(fit(box, screen)).toEqual(box)
  expect(fit(screen, screen)).toEqual(screen)
  expect(fit({ ...box, x: 4000, y: 2000 }, screen)).toEqual({ ...box, x: 720, y: 330 })
  expect(fit({ ...box, x: -4000, y: -900 }, screen)).toEqual({ ...box, x: 0, y: 25 })
  expect(fit({ x: 50, y: 50, width: 2560, height: 1415 }, screen)).toEqual(screen)
})
