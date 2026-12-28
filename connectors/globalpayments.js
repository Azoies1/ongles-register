/* register-terminal
{
  "standard": 1,
  "id": "globalpayments",
  "name": "Global Payments",
  "version": "1.0.0",
  "author": "Register project",
  "countries": ["CA", "US"],
  "hosts": ["apis.globalpay.com", "apis.sandbox.globalpay.com"],
  "experimental": true,
  "fields": [
    { "key": "appId", "label": "App ID", "labelFr": "ID de l’application", "secret": false, "help": "From your app in the Global Payments developer portal.", "helpFr": "De votre application dans le portail développeur de Global Payments." },
    { "key": "appKey", "label": "App key", "labelFr": "Clé de l’application", "secret": true },
    { "key": "accountName", "label": "Terminal account name", "labelFr": "Nom du compte du terminal", "secret": false, "help": "The processing account that the terminal is linked to for Meet in the Cloud.", "helpFr": "Le compte de traitement auquel le terminal est relié pour Meet in the Cloud." },
    { "key": "mode", "label": "Pretend mode", "labelFr": "Mode fictif", "secret": false, "help": "Leave empty. For developers: sandbox uses the test system.", "helpFr": "Laissez vide. Pour les développeurs : sandbox utilise le système d’essai." }
  ]
}
*/
// GP API "Meet in the Cloud" for UPA terminals. Written from Global Payments' own open-source SDK:
// https://github.com/globalpayments/node-sdk (src/Terminals/UPA, src/Gateways/GpApiConnector.ts)
const base = (env) => {
  if (env.config.mode && env.config.mode !== 'sandbox') throw env.notSent(env.say('Pretend mode must be empty or the word sandbox. Fix it in Settings.', 'Le mode fictif doit être vide ou le mot sandbox. Corrigez-le dans les Réglages.'))
  return env.config.mode === 'sandbox' ? 'https://apis.sandbox.globalpay.com/ucp' : 'https://apis.globalpay.com/ucp'
}
const headers = { accept: 'application/json', 'content-type': 'application/json', 'x-gp-version': '2021-03-22' }
const noAnswer = (env, status) => new Error(env.say(`Global Payments answered with error ${status}.`, `Global Payments a répondu avec l’erreur ${status}.`))
const country = (env) => (env.currency === 'CAD' ? 'CA' : 'US')

let saved = { key: '', value: '', until: 0 }
async function token(env) {
  const key = env.config.appId + env.secret('appKey') + env.config.mode
  if (saved.key === key && Date.now() < saved.until) return saved.value
  const nonce = new Date().toISOString()
  const hash = await crypto.subtle.digest('SHA-512', new TextEncoder().encode(nonce + env.secret('appKey')))
  const secret = [...new Uint8Array(hash)].map((b) => b.toString(16).padStart(2, '0')).join('')
  const res = await env.fetch(`${base(env)}/accesstoken`, { method: 'POST', headers, body: JSON.stringify({ app_id: env.config.appId, nonce, secret, grant_type: 'client_credentials' }) })
  if (!res.ok) throw new Error(env.say('Global Payments refused the App ID or App key.', 'Global Payments a refusé l’ID ou la clé de l’application.'))
  const t = res.json()
  saved = { key, value: t.token, until: Date.now() + Math.max(0, (Number(t.seconds_to_expire) || 600) - 300) * 1000 }
  return t.token
}
const call = async (env, path, init = {}) => env.fetch(base(env) + path, { ...init, headers: { ...headers, authorization: `Bearer ${await token(env)}` } })
/** The terminal speaks in dollars ("9.46"). */
const cents = (v) => Math.round(Number(v) * 100)

module.exports = {
  async start(env, p) {
    if (!env.config.appId || !env.secret('appKey') || !env.config.accountName) throw env.notSent(env.say('The Global Payments terminal is not fully set up. Nothing was sent.', 'Le terminal Global Payments n’est pas complètement configuré. Rien n’a été envoyé.'))
    try { await token(env) } catch (e) { throw env.notSent(e.neverSent ? env.say('No internet: the payment was not sent.', 'Pas d’Internet : le paiement n’a pas été envoyé.') : e.message) }
    const transaction = { baseAmount: (p.amountCents / 100).toFixed(2), invoiceNbr: p.reference }
    if (p.tipCents) transaction.tipAmount = (p.tipCents / 100).toFixed(2)
    const requestId = String(10000000 + (crypto.getRandomValues(new Uint32Array(1))[0] % 90000000))
    let res
    try {
      // The answer comes when the customer is done.
      res = await call(env, '/devices', {
        method: 'POST', timeoutMs: 170000,
        body: JSON.stringify({ account_name: env.config.accountName, channel: 'CP', country: country(env), currency: env.currency, reference: p.reference, request: { message: 'MSG', data: { command: 'Sale', EcrId: '1', requestId, data: { params: {}, transaction } } } })
      })
    } catch (e) {
      if (e.neverSent) throw env.notSent(env.say('No internet: the payment was not sent.', 'Pas d’Internet : le paiement n’a pas été envoyé.'))
      throw e
    }
    if ([400, 401, 403, 404].includes(res.status)) throw env.notSent(env.say(`Global Payments refused the request (error ${res.status}). Nothing was sent. Check the setup in Settings.`, `Global Payments a refusé la demande (erreur ${res.status}). Rien n’a été envoyé. Vérifiez la configuration dans les Réglages.`))
    if (!res.ok) throw noAnswer(env, res.status)
    const answer = res.json().response || {}, result = answer.cmdResult || {}, data = answer.data || {}, host = data.host || {}, card = data.payment || {}
    if (String(answer.requestId) !== requestId) throw new Error('The answer belongs to another request.')
    if (result.result !== 'Success') {
      if (/cancel/i.test(result.errorMessage || '')) return { status: 'cancelled' }
      if (host.responseCode && host.responseCode !== '00') return { status: 'declined' }
      throw new Error(`${result.errorCode || ''} ${result.errorMessage || ''}`)
    }
    if (host.responseCode !== '00') throw env.needsPerson(env.say('Global Payments gave an unexpected result. Check the terminal and your account.', 'Global Payments a donné un résultat inattendu. Vérifiez le terminal et votre compte.'))
    if (Number(host.cashBackAmount) > 0 || Number(host.surcharge) > 0) throw env.needsPerson(env.say('Cash back or a surcharge was added, which this register cannot record.', 'Une remise d’argent ou des frais ont été ajoutés, que cette caisse ne peut pas noter.'))
    // The request number was made for this sale only, so the answer is ours.
    return { status: 'approved', reference: p.reference, transactionId: String(host.referenceNumber || ''), chargedCents: cents(host.totalAmount), currency: null, cardLast4: String(card.maskedPan || card.maskedPAN || '').slice(-4), cardBrand: card.cardType }
  },

  async check(env, p) {
    const query = new URLSearchParams({ reference: p.reference, from_time_created: new Date(Date.parse(p.startedAt) - 86400000).toISOString().slice(0, 10), page_size: '20' })
    const res = await call(env, `/transactions?${query}`)
    if (!res.ok) throw noAnswer(env, res.status)
    const mine = (res.json().transactions || []).filter((t) => t.reference === p.reference && t.type === 'SALE')
    const good = mine.filter((t) => ['CAPTURED', 'FUNDED'].includes(t.status))
    if (good.length > 1) throw env.needsPerson(env.say('Global Payments shows more than one payment for this sale.', 'Global Payments montre plus d’un paiement pour cette vente.'))
    if (mine.some((t) => ['REVERSED', 'REFUNDED'].includes(t.status))) throw env.needsPerson(env.say('This payment was approved and then cancelled.', 'Ce paiement a été approuvé puis annulé.'))
    if (!good.length) return mine.some((t) => t.status === 'DECLINED') ? { status: 'declined' } : { status: 'waiting' }
    const t = good[0], card = (t.payment_method && t.payment_method.card) || {}
    // Here the amount is already in cents.
    return { status: 'approved', reference: t.reference, transactionId: t.id, chargedCents: Number(t.amount), currency: t.currency, cardLast4: card.masked_number_last4 && String(card.masked_number_last4).slice(-4), cardBrand: card.brand }
  },

  async test(env) {
    if (!env.config.appId || !env.secret('appKey')) throw new Error(env.say('Enter the App ID and the App key first.', 'Entrez d’abord l’ID et la clé de l’application.'))
    await token(env)
    return (env.config.mode ? env.say('PRETEND MODE: no real money. ', 'MODE FICTIF : pas d’argent réel. ') : '') + env.say('Global Payments accepted the keys. This does not check the terminal itself: do a small real payment to confirm it.', 'Global Payments a accepté les clés. Ceci ne vérifie pas le terminal : faites un petit vrai paiement pour confirmer.')
  }
}
