/** Just enough ESC/POS for an 80 mm / 58 mm receipt printer. */
export interface EscPosOptions { widthChars: number; codepage: number; accents: boolean }

/** Windows-1252 characters that live outside Latin-1. */
const cp1252: Record<string, number> = { '€': 0x80, '‚': 0x82, '„': 0x84, '…': 0x85, '‰': 0x89, 'Œ': 0x8c, '‘': 0x91, '’': 0x92, '“': 0x93, '”': 0x94, '•': 0x95, '–': 0x96, '—': 0x97, '™': 0x99, 'œ': 0x9c, 'Ÿ': 0x9f }
const plain: Record<string, string> = { 'œ': 'oe', 'Œ': 'OE', 'æ': 'ae', 'Æ': 'AE', '‘': "'", '’': "'", '“': '"', '”': '"', '«': '"', '»': '"', '–': '-', '—': '-', '…': '...', '•': '*', '€': 'EUR' }

/** Text from people or from the internet must never be able to send commands to the printer. */
export const clean = (s: string): string => s.normalize('NFC').replace(/[\s\u00a0\u202f]/g, ' ').replace(/[\u0000-\u001f\u007f-\u009f]/g, '')

export function encode(s: string, accents: boolean): Buffer {
  let t = clean(s)
  if (!accents) t = t.replace(/[^\x20-\x7e]/g, (c) => plain[c] ?? c.normalize('NFD').replace(/[\u0300-\u036f]/g, ''))
  return Buffer.from(Array.from(t, (c) => {
    const n = c.codePointAt(0)!
    return (n >= 0x20 && n <= 0x7e) || (accents && n >= 0xa0 && n <= 0xff) ? n : (accents && cp1252[c]) || 0x3f
  }))
}

export function wrap(s: string, width: number): string[] {
  const out: string[] = []
  let line = ''
  for (let word of clean(s).split(' ').filter(Boolean)) {
    if (line && line.length + 1 + word.length <= width) { line += ` ${word}`; continue }
    if (line) out.push(line)
    while (word.length > width) { out.push(word.slice(0, width)); word = word.slice(width) }
    line = word
  }
  if (line) out.push(line)
  return out
}

export class EscPos {
  private parts: Buffer[] = []
  private big = false
  constructor(private o: EscPosOptions) {
    this.raw(0x1b, 0x40).raw(0x1b, 0x74, o.codepage & 0xff)
  }
  raw(...bytes: number[]): this { this.parts.push(Buffer.from(bytes)); return this }
  align(a: 'left' | 'center' | 'right'): this { return this.raw(0x1b, 0x61, { left: 0, center: 1, right: 2 }[a]) }
  bold(on: boolean): this { return this.raw(0x1b, 0x45, on ? 1 : 0) }
  double(on: boolean): this { this.big = on; return this.raw(0x1d, 0x21, on ? 0x11 : 0) }
  private get width(): number { return this.big ? Math.floor(this.o.widthChars / 2) : this.o.widthChars }
  private line(s: string): this { this.parts.push(encode(s, this.o.accents), Buffer.from([0x0a])); return this }
  /** Each line of the input is wrapped to the paper width. */
  text(s: string): this { for (const p of s.split(/\r?\n/)) for (const l of wrap(p, this.width)) this.line(l); return this }
  /** Name on the left (wrapped if long), amount flush right on the first line. */
  row(left: string, right: string, indent = ''): this {
    const w = this.width, r = clean(right)
    const room = w - r.length - 1 - indent.length
    if (room < 8) { this.text(indent + left); return this.line(r.padStart(w)) }
    const [first = '', ...rest] = wrap(left, room)
    this.line((indent + first).padEnd(w - r.length) + r)
    for (const l of rest) this.line(indent + l)
    return this
  }
  rule(): this { return this.line('-'.repeat(this.width)) }
  feed(n = 1): this { return this.raw(0x1b, 0x64, n) }
  cut(): this { return this.raw(0x1d, 0x56, 0x42, 0x00) }
  drawer(pin: 0 | 1): this { return this.raw(0x1b, 0x70, pin, 25, 250) }
  build(): Buffer { return Buffer.concat(this.parts) }
}
