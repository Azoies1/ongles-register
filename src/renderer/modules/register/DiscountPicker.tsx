import type { Discount } from '@shared/types'
import { Field, Input, MoneyInput } from '@/ui/kit'
import { useSettings } from '@/lib/app'
import { L } from '@/lib/i18n'

export function DiscountPicker({ value, onChange }: { value: Discount | null; onChange: (d: Discount | null) => void }): JSX.Element {
  const presets = useSettings().sale.discountPresets
  const reason = value?.reason ?? ''
  const reasons = [L('Loyal customer', 'Client fidèle'), L('Birthday', 'Anniversaire'), L('Promotion', 'Promotion'), L('Make it right', 'Geste commercial')]
  return (
    <div className="stack">
      <div className="register-chips" role="group" aria-label={L('Discount', 'Rabais')}>
        <button type="button" aria-pressed={!value} onClick={() => onChange(null)}>{L('None', 'Aucun')}</button>
        {presets.map((p) => <button type="button" key={p} aria-pressed={value?.type === 'percent' && value.value === p} onClick={() => onChange({ type: 'percent', value: p, reason })}>{p}%</button>)}
      </div>
      <Field label={L('Or an amount off', 'Ou un montant en moins')}>
        <MoneyInput value={value?.type === 'amount' ? value.value : null} onChange={(c) => onChange(c ? { type: 'amount', value: Math.max(0, c), reason } : null)} />
      </Field>
      {value && (
        <div className="stack tight">
          <Field label={L('Reason (optional)', 'Raison (facultatif)')}><Input value={reason} onChange={(e) => onChange({ ...value, reason: e.target.value })} /></Field>
          <div className="register-chips small-chips">{reasons.map((r) => <button type="button" key={r} aria-pressed={reason === r} onClick={() => onChange({ ...value, reason: r })}>{r}</button>)}</div>
        </div>
      )}
    </div>
  )
}
