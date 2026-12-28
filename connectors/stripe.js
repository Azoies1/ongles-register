/* register-terminal
{
  "standard": 1,
  "id": "stripe",
  "name": "Stripe Terminal",
  "version": "1.0.0",
  "author": "Register project",
  "countries": ["CA", "US"],
  "hosts": ["api.stripe.com"],
  "experimental": true,
  "fields": [
    { "key": "secretKey", "label": "Secret key", "labelFr": "Clé secrète", "secret": true, "help": "From the Stripe Dashboard, Developers, API keys. A restricted key that can only write PaymentIntents and Terminal readers is safer.", "helpFr": "Dans le tableau de bord Stripe, Développeurs, Clés API. Une clé restreinte aux PaymentIntents et aux lecteurs Terminal est plus sûre." },
    { "key": "readerId", "label": "Reader", "labelFr": "Lecteur", "secret": false, "placeholder": "tmr_…", "help": "Leave it empty and press Test connection to see your readers.", "helpFr": "Laissez vide et appuyez sur Tester la connexion pour voir vos lecteurs." }
  ]
}
*/
// Server-driven Stripe Terminal, for smart readers: https://docs.stripe.com/terminal/payments/collect-card-payment
const BASE = 'https://api.stripe.com/v1'
const REFUSED = [400, 401, 403, 404, 422]

function call(env, path, form, key) {
  const headers = { authorization: `Bearer ${env.secret('secretKey')}`, 'stripe-version': '2025-03-31.basil' }
  if (!form) return env.fetch(BASE + path, { headers })
  headers['content-type'] = 'application/x-www-form-urlencoded'
  if (key) headers['idempotency-key'] = key
  return env.fetch(BASE + path, { method: 'POST', headers, body: new URLSearchParams(form).toString() })
}
const noAnswer = (env, status) => new Error(env.say(`Stripe answered with error ${status}.`, `Stripe a répondu avec l’erreur ${status}.`))
async function get(env, path) {
  const res = await call(env, path)
  if (!res.ok) throw noAnswer(env, res.status)
  return res.json()
}
const codeOf = (res) => { try { return res.json().error.code || '' } catch { return '' } }

module.exports = {
  async start(env, p) {
    if (!env.secret('secretKey') || !env.config.readerId) throw env.notSent(env.say('The Stripe reader is not fully set up. Nothing was sent.', 'Le lecteur Stripe n’est pas complètement configuré. Rien n’a été envoyé.'))
    const form = [['amount', p.amountCents + p.tipCents], ['currency', env.currency.toLowerCase()], ['capture_method', 'automatic'], ['payment_method_types[]', 'card_present'], ['metadata[register_reference]', p.reference]]
    if (env.currency === 'CAD') form.push(['payment_method_types[]', 'interac_present'])
    // Making the PaymentIntent charges nobody, so any failure here means that nothing was sent.
    let intent
    try {
      const res = await call(env, '/payment_intents', form, `${p.reference}-intent`)
      if (!res.ok) throw noAnswer(env, res.status)
      intent = res.json()
      await env.remember(intent.id)
    } catch (e) {
      throw env.notSent(env.say('Stripe could not be reached or refused the request. Nothing was sent to the reader. Check the internet and the secret key.', 'Stripe est injoignable ou a refusé la demande. Rien n’a été envoyé au lecteur. Vérifiez Internet et la clé secrète.'))
    }
    let res
    try {
      res = await call(env, `/terminal/readers/${encodeURIComponent(env.config.readerId)}/process_payment_intent`,
        [['payment_intent', intent.id], ['process_config[enable_customer_cancellation]', 'true'], ['process_config[skip_tipping]', String(!p.askTip)]], `${p.reference}-process`)
    } catch (e) {
      if (e.neverSent) throw env.notSent(env.say('No internet: the payment was not sent.', 'Pas d’Internet : le paiement n’a pas été envoyé.'))
      throw e
    }
    if (res.ok) return
    const code = codeOf(res)
    // Stripe says a timeout can be wrong: the reader may have the payment on its screen.
    if (!REFUSED.includes(res.status) || code === 'terminal_reader_timeout' || code === 'intent_invalid_state') throw noAnswer(env, res.status)
    if (code === 'terminal_reader_busy') throw env.notSent(env.say('The reader is busy. Nothing was sent. Finish what is on its screen, then try again.', 'Le lecteur est occupé. Rien n’a été envoyé. Terminez ce qui est à l’écran, puis réessayez.'))
    if (code === 'terminal_reader_offline') throw env.notSent(env.say('The reader is off or not connected. Nothing was sent.', 'Le lecteur est éteint ou non connecté. Rien n’a été envoyé.'))
    throw env.notSent(env.say(`Stripe refused the request (error ${res.status}). Nothing was sent. Check the key and the reader in Settings.`, `Stripe a refusé la demande (erreur ${res.status}). Rien n’a été envoyé. Vérifiez la clé et le lecteur dans les Réglages.`))
  },

  async check(env, p) {
    // The note is saved before the reader is told anything.
    if (!p.note) return { status: 'cancelled', message: env.say('The payment never reached the reader.', 'Le paiement n’a jamais atteint le lecteur.') }
    const intent = await get(env, `/payment_intents/${encodeURIComponent(p.note)}?expand[]=latest_charge`)
    const reference = intent.metadata && intent.metadata.register_reference
    if (intent.status === 'succeeded') {
      const charge = intent.latest_charge || {}, how = charge.payment_method_details || {}, card = how.card_present || how.interac_present || {}
      if (charge.refunded || charge.amount_refunded > 0) throw env.needsPerson(env.say('This payment was approved and then refunded.', 'Ce paiement a été approuvé puis remboursé.'))
      return { status: 'approved', reference, transactionId: intent.id, chargedCents: intent.amount_received, currency: intent.currency, cardLast4: card.last4, cardBrand: how.interac_present ? 'Interac' : card.brand }
    }
    if (intent.status === 'canceled') return { status: 'cancelled' }
    if (intent.status !== 'requires_payment_method') return { status: 'waiting' }
    const action = (await get(env, `/terminal/readers/${encodeURIComponent(env.config.readerId)}`)).action
    const ours = action && action.process_payment_intent && action.process_payment_intent.payment_intent === intent.id
    if (ours && action.status === 'failed') {
      if (action.failure_code === 'connection_error') return { status: 'waiting' } // it may still have gone through
      return action.failure_code === 'customer_canceled' ? { status: 'cancelled' } : { status: 'declined' }
    }
    if (ours || Date.now() - Date.parse(p.startedAt) < 30000) return { status: 'waiting' }
    return { status: 'cancelled', message: env.say('The reader is no longer asking for this payment.', 'Le lecteur ne demande plus ce paiement.') }
  },

  async test(env) {
    if (!env.secret('secretKey')) throw new Error(env.say('Enter the Stripe secret key first.', 'Entrez d’abord la clé secrète Stripe.'))
    const res = await call(env, '/terminal/readers?limit=20')
    if (res.status === 401 || res.status === 403) throw new Error(env.say('Stripe refused the key. Copy it again.', 'Stripe a refusé la clé. Copiez-la de nouveau.'))
    if (!res.ok) throw noAnswer(env, res.status)
    const readers = res.json().data || [], list = readers.map((r) => `${r.id} (${r.label || r.device_type}, ${r.status})`).join(', ')
    const pretend = /^(sk|rk)_test_/.test(env.secret('secretKey')) ? env.say('PRETEND MODE: this is a test key, no real money. ', 'MODE FICTIF : c’est une clé de test, pas d’argent réel. ') : ''
    if (readers.some((r) => r.id === env.config.readerId)) return pretend + env.say('Stripe knows this reader. Do a small real payment to confirm it.', 'Stripe reconnaît ce lecteur. Faites un petit vrai paiement pour confirmer.')
    return pretend + env.say(`Stripe accepted the key. Copy your reader’s code above. Readers found: ${list || 'none, register it in the Stripe Dashboard first'}.`, `Stripe a accepté la clé. Copiez le code de votre lecteur ci-dessus. Lecteurs trouvés : ${list || 'aucun, enregistrez-le d’abord dans le tableau de bord Stripe'}.`)
  }
}
