import { useEffect, useState } from 'react'
import { ArrowLeft } from 'lucide-react'
import type { Staff } from '@shared/types'
import { app, boot, useSettings } from './lib/app'
import { call, CallError } from './lib/api'
import { L, date, errText, time } from './lib/i18n'
import { Avatar, Button, PinPad } from './ui/kit'
export function Login(): JSX.Element {
  const staff = app.use((s) => s.staff), { store } = useSettings()
  const [who, setWho] = useState<Staff | null>(null), [pin, setPin] = useState(''), [error, setError] = useState(''), [now, setNow] = useState(new Date())
  useEffect(() => { const t = setInterval(() => setNow(new Date()), 5000); return () => clearInterval(t) }, [])
  const enter = async (): Promise<void> => {
    try { await call('auth.login', { staffId: who!.id, pin }); await boot() } catch (e) { setPin(''); setError(e instanceof CallError ? errText(e.info) : '') }
  }
  return (
    <div className="login">
      <div className="login-side"><div>{store.logo ? <img src={store.logo} alt={store.name} /> : <h1>{store.name}</h1>}</div><div><div className="clock">{time(now.toISOString())}</div><p>{date(now, { weekday: 'long', month: 'long', day: 'numeric' })}</p></div></div>
      <div className="login-main">
        {who ? <><Avatar name={who.name} color={who.color} size={72} /><h2>{L(`Hi ${who.name}, enter your PIN`, `Bonjour ${who.name}, entrez votre NIP`)}</h2>
          <PinPad value={pin} onChange={(v) => { setPin(v); if (v) setError('') }} onEnter={enter} error={error} />
          <Button kind="quiet" icon={ArrowLeft} onClick={() => { setWho(null); setPin(''); setError('') }}>{L('Not you?', 'Ce n’est pas vous?')}</Button></>
          : <><h2>{L('Who’s at the register?', 'Qui est à la caisse?')}</h2><div className="people">{staff.filter((s) => s.active && s.hasPin).map((s) => <button key={s.id} className="person" onClick={() => setWho(s)}><Avatar name={s.name} color={s.color} size={64} />{s.name}</button>)}</div></>}
      </div>
    </div>
  )
}
