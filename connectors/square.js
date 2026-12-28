/* register-terminal
{
  "standard": 1,
  "id": "square",
  "name": "Square Terminal",
  "version": "1.0.0",
  "author": "Register project",
  "countries": ["CA", "US"],
  "hosts": ["connect.squareup.com", "connect.squareupsandbox.com"],
  "experimental": true,
  "fields": [
    { "key": "accessToken", "label": "Access token", "labelFr": "Jeton d’accès", "secret": true, "help": "From the Square Developer Console: your application, Credentials, Production.", "helpFr": "Dans la console Square Developer : votre application, Credentials, Production." },
    { "key": "deviceId", "label": "Terminal number", "labelFr": "Numéro du terminal", "secret": false, "help": "Leave it empty and press Test connection: the register tells you what to do.", "helpFr": "Laissez vide et appuyez sur Tester la connexion : la caisse vous dit quoi faire." },
    { "key": "mode", "label": "Pretend mode", "labelFr": "Mode fictif", "secret": false, "help": "Leave empty. For developers: sandbox uses Square’s pretend money.", "helpFr": "Laissez vide. Pour les développeurs : sandbox utilise l’argent fictif de Square." }
  ]
}
*/
// Square Terminal API: https://developer.squareup.com/docs/terminal-api/overview
const REFUSED = [400, 401, 403, 404, 422]

const base = (env) => {
  if (env.config.mode && env.config.mode !== 'sandbox') throw env.notSent(env.say('Pretend mode must be empty or the word sandbox. Fix it in Settings.', 'Le mode fictif doit être vide ou le mot sandbox. Corrigez-le dans les Réglages.'))
  return env.config.mode === 'sandbox' ? 'https://connect.squareupsandbox.com/v2' : 'https://connect.squareup.com/v2'
}
const call = (env, path, body) => env.fetch(base(env) + path, {
  method: body ? 'POST' : 'GET',
  headers: { authorization: `Bearer ${env.secret('accessToken')}`, 'square-version': '2025-01-23', 'content-type': 'application/json' },
  body: body && JSON.stringify(body)
})
const noAnswer = (env, status) => new Error(env.say(`Square answered with error ${status}.`, `Square a répondu avec l’erreur ${status}.`))
async function get(env, path, body) {
  const res = await call(env, path, body)
  if (!res.ok) throw noAnswer(env, res.status)
  return res.json()
}

module.exports = {
  async start(env, p) {
    if (!env.secret('accessToken') || !env.config.deviceId) throw env.notSent(env.say('The Square Terminal is not fully set up. Nothing was sent.', 'Le terminal Square n’est pas complètement configuré. Rien n’a été envoyé.'))
    const money = (amount) => ({ amount, currency: env.currency })
    const checkout = {
      amount_money: money(p.amountCents), reference_id: p.reference,
      device_options: { device_id: env.config.deviceId, skip_receipt_screen: true, tip_settings: { allow_tipping: p.askTip } }
    }
    if (p.tipCents) checkout.tip_money = money(p.tipCents)
    let res
    try { res = await call(env, '/terminals/checkouts', { idempotency_key: p.reference, checkout }) } catch (e) {
      if (e.neverSent) throw env.notSent(env.say('No internet: the payment was not sent.', 'Pas d’Internet : le paiement n’a pas été envoyé.'))
      throw e
    }
    if (REFUSED.includes(res.status)) throw env.notSent(env.say(`Square refused the request (error ${res.status}). Nothing was sent. Check the access token and terminal number in Settings.`, `Square a refusé la demande (erreur ${res.status}). Rien n’a été envoyé. Vérifiez le jeton et le numéro du terminal dans les Réglages.`))
    if (!res.ok) throw noAnswer(env, res.status)
    await env.remember(res.json().checkout.id)
  },

  async check(env, p) {
    let checkout
    if (p.note) checkout = (await get(env, `/terminals/checkouts/${encodeURIComponent(p.note)}`)).checkout
    else {
      // Square's answer to start was lost: look for our reference among this terminal's recent checkouts.
      const since = new Date(Date.parse(p.startedAt) - 5 * 60000).toISOString()
      const found = await get(env, '/terminals/checkouts/search', { query: { filter: { device_id: env.config.deviceId, created_at: { start_at: since } } }, limit: 100 })
      checkout = (found.checkouts || []).find((c) => c.reference_id === p.reference)
      if (!checkout) return { status: 'waiting' }
    }
    if (checkout.reference_id !== p.reference) throw env.needsPerson(env.say('Square answered about another sale.', 'Square a répondu au sujet d’une autre vente.'))
    if (checkout.status === 'CANCELED') {
      return { status: 'cancelled', message: checkout.cancel_reason === 'TIMED_OUT' ? env.say('Nobody paid in time, so the terminal stopped.', 'Personne n’a payé à temps; le terminal s’est arrêté.') : env.say('The payment was cancelled on the terminal.', 'Le paiement a été annulé sur le terminal.') }
    }
    if (checkout.status !== 'COMPLETED') return { status: 'waiting' }
    const payments = []
    for (const id of checkout.payment_ids || []) payments.push((await get(env, `/payments/${encodeURIComponent(id)}`)).payment)
    const paid = payments.filter((x) => x.status === 'COMPLETED')
    if (!paid.length) return { status: 'waiting' }
    if (paid.length > 1) throw env.needsPerson(env.say('Square shows more than one payment for this sale. The customer may have been charged twice.', 'Square montre plus d’un paiement pour cette vente. Le client a peut-être été débité deux fois.'))
    const x = paid[0], card = (x.card_details && x.card_details.card) || {}
    if (x.refunded_money && x.refunded_money.amount > 0) throw env.needsPerson(env.say('This payment was approved and then refunded.', 'Ce paiement a été approuvé puis remboursé.'))
    return { status: 'approved', reference: checkout.reference_id, transactionId: x.id, chargedCents: x.total_money.amount, currency: x.total_money.currency, cardLast4: card.last_4, cardBrand: card.card_brand }
  },

  async test(env) {
    if (!env.secret('accessToken')) throw new Error(env.say('Enter the Square access token first.', 'Entrez d’abord le jeton d’accès Square.'))
    const res = await call(env, '/devices')
    if (res.status === 401 || res.status === 403) throw new Error(env.say('Square refused the access token. Copy it again.', 'Square a refusé le jeton d’accès. Copiez-le de nouveau.'))
    if (!res.ok) throw noAnswer(env, res.status)
    const pretend = env.config.mode ? env.say('PRETEND MODE: no real money. ', 'MODE FICTIF : pas d’argent réel. ') : ''
    const ids = (res.json().devices || []).map((d) => d.attributes && d.attributes.manufacturers_id).filter(Boolean)
    if (env.config.deviceId) {
      const known = ids.includes(env.config.deviceId)
      return pretend + (known || env.config.mode ? env.say('Square knows this terminal. Do a small real payment to confirm it.', 'Square reconnaît ce terminal. Faites un petit vrai paiement pour confirmer.') : env.say(`Square accepted the token but does not list this terminal. It lists: ${ids.join(', ') || 'none'}.`, `Square a accepté le jeton, mais ne trouve pas ce terminal. Terminaux trouvés : ${ids.join(', ') || 'aucun'}.`))
    }
    const { device_code: code } = await get(env, '/devices/codes', { idempotency_key: crypto.randomUUID(), device_code: { name: 'Register', product_type: 'TERMINAL_API' } })
    return pretend + env.say(`On the Square Terminal, sign in with this device code within 5 minutes: ${code.code}. Then enter the terminal’s serial number above. Terminals found so far: ${ids.join(', ') || 'none'}.`, `Sur le terminal Square, connectez-vous avec ce code d’appareil d’ici 5 minutes : ${code.code}. Entrez ensuite le numéro de série du terminal ci-dessus. Terminaux trouvés : ${ids.join(', ') || 'aucun'}.`)
  }
}
