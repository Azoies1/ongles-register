import { useEffect, useRef, useState } from 'react'
import { money } from '@shared/format'
import { $, getLang } from '@/lib/i18n'

export interface Bar { key: string; /** under the bar */ tick: string; /** in the hover box */ title: string; cents: number; count: number }

/** Round axis steps: 1, 2, 5 × 10ⁿ dollars. */
function step(max: number): number {
  const raw = max / 4, base = 10 ** Math.floor(Math.log10(raw))
  return [1, 2, 5, 10].map((m) => m * base).find((s) => s >= raw)!
}
const axis = (cents: number): string => money(cents, getLang()).replace(/[.,]00(?!\d)/, '')

/** One series of bars in plain SVG, with a value box on hover or keyboard focus. */
export function BarChart({ bars, label, countText }: { bars: Bar[]; label: string; countText: (n: number) => string }): JSX.Element {
  const box = useRef<HTMLDivElement>(null), [width, setWidth] = useState(800), [on, setOn] = useState<number | null>(null)
  useEffect(() => {
    const o = new ResizeObserver(([e]) => setWidth(e.contentRect.width))
    o.observe(box.current!)
    return () => o.disconnect()
  }, [])
  const H = 240, left = 68, top = 12, bottom = 26
  const hi = Math.max(0, ...bars.map((b) => b.cents)), lo = Math.min(0, ...bars.map((b) => b.cents))
  const s = step(Math.max(hi - lo, 100)), max = Math.max(s, Math.ceil(hi / s) * s), min = Math.floor(lo / s) * s
  const y = (v: number): number => top + ((max - v) / (max - min)) * (H - top - bottom)
  const slot = Math.max(1, (width - left - 4) / Math.max(1, bars.length)), w = Math.max(2, Math.min(24, slot - 2))
  const ticks: number[] = []
  for (let v = min; v <= max; v += s) ticks.push(v)
  const every = Math.ceil(46 / slot)
  const shape = (i: number, v: number): string => {
    const x = left + i * slot + (slot - w) / 2, zero = y(0), end = y(v), r = Math.min(4, w / 2, Math.abs(zero - end)), dir = v >= 0 ? 1 : -1
    return `M${x},${zero}V${end + r * dir}Q${x},${end} ${x + r},${end}H${x + w - r}Q${x + w},${end} ${x + w},${end + r * dir}V${zero}Z`
  }
  const tip = on === null ? null : bars[on]
  return (
    <div className="reports-chart" ref={box} onMouseLeave={() => setOn(null)}>
      <svg width={width} height={H} role="img" aria-label={label}>
        {ticks.map((v) => <g key={v}><line className={v === 0 ? 'reports-zero' : 'reports-grid'} x1={left} x2={width} y1={y(v)} y2={y(v)} /><text x={left - 8} y={y(v) + 4} textAnchor="end">{axis(v)}</text></g>)}
        {bars.map((b, i) => (
          <g key={b.key}>
            {b.cents !== 0 && <path className={on === i ? 'reports-bar on' : 'reports-bar'} d={shape(i, b.cents)} />}
            {i % every === 0 && <text x={left + i * slot + slot / 2} y={H - 6} textAnchor="middle">{b.tick}</text>}
            <rect x={left + i * slot} y={0} width={slot} height={H} fill="transparent" tabIndex={0} aria-label={`${b.title}: ${$(b.cents)}`} onMouseEnter={() => setOn(i)} onFocus={() => setOn(i)} onBlur={() => setOn(null)} />
          </g>
        ))}
      </svg>
      {tip && <div className="reports-tip" style={{ left: Math.min(Math.max(left + on! * slot + slot / 2, 90), width - 90), top: Math.max(0, y(Math.max(0, tip.cents)) - 72) }}><b>{$(tip.cents)}</b><span>{tip.title}</span><span>{countText(tip.count)}</span></div>}
    </div>
  )
}
