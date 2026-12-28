/* register-terminal
{
  "standard": 1,
  "id": "clover",
  "name": "Clover",
  "version": "1.0.0",
  "author": "Register project",
  "countries": ["CA", "US"],
  "hosts": ["api.clover.com", "apisandbox.dev.clover.com"],
  "experimental": true,
  "fields": [
    { "key": "serial", "label": "Device serial number", "labelFr": "Numéro de série de l’appareil", "secret": false, "help": "On the Clover, under Settings, About. The Cloud Pay Display app must be open on it.", "helpFr": "Sur le Clover, sous Réglages, À propos. L’application Cloud Pay Display doit y être ouverte." },
    { "key": "appId", "label": "Clover app ID", "labelFr": "ID de l’application Clover", "secret": false, "help": "From your application in the Clover Developer Dashboard. Needed to renew the token.", "helpFr": "De votre application dans le tableau de bord développeur Clover. Sert à renouveler le jeton." },
    { "key": "accessToken", "label": "Access token", "labelFr": "Jeton d’accès", "secret": true, "help": "Made when the store approves your Clover application.", "helpFr": "Créé quand le commerce approuve votre application Clover." },
    { "key": "refreshToken", "label": "Refresh token", "labelFr": "Jeton de renouvellement", "secret": true, "help": "Comes with the access token. The register uses it to renew both.", "helpFr": "Fourni avec le jeton d’accès. La caisse s’en sert pour renouveler les deux." },
    { "key": "mode", "label": "Pretend mode", "labelFr": "Mode fictif", "secret": false, "help": "Leave empty. For developers: sandbox uses Clover’s test system.", "helpFr": "Laissez vide. Pour les développeurs : sandbox utilise le système d’essai de Clover." }
  ]
}
*/
// REST Pay Display through the cloud: https://docs.clover.com/dev/docs/rest-pay-overview
const base = (env) => {
  if (env.config.mode && env.config.mode !== 'sandbox') throw env.notSent(env.say('Pretend mode must be empty or the word sandbox. Fix it in Settings.', 'Le mode fictif doit être vide ou le mot sandbox. Corrigez-le dans les Réglages.'))
  return env.config.mode === 'sandbox' ? 'https://apisandbox.dev.clover.com' : 'https://api.clover.com'
}
const noAnswer = (env, status) => new Error(env.say(`Clover answered with error ${status}.`, `Clover a répondu avec l’erreur ${status}.`))

/** Access tokens last about 30 minutes, and a refresh token works once: renew one at a time and save before use. */
let goodUntil = 0, renewing = null
async function token(env) {
  if (!env.secret('refreshToken') || !env.config.appId || Date.now() < goodUntil) return env.secret('accessToken')
  renewing = renewing || (async () => {
    const res = await env.fetch(`${base(env)}/oauth/v2/refresh`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ client_id: env.config.appId, refresh_token: env.secret('refreshToken') }) })
    if (!res.ok) throw new Error(env.say('Clover refused to renew the token. The owner must connect Clover again in Settings.', 'Clover a refusé de renouveler le jeton. Le propriétaire doit reconnecter Clover dans les Réglages.'))
    const t = res.json()
    await env.saveSecret('refreshToken', t.refresh_token)
    await env.saveSecret('accessToken', t.access_token)
    goodUntil = t.access_token_expiration * 1000 - 5 * 60000
    return t.access_token
  })().finally(() => { renewing = null })
  return renewing
}
async function call(env, path, init = {}) {
  const bearer = await token(env)
  return env.fetch(`${base(env)}/connect${path}`, { ...init, headers: { authorization: `Bearer ${bearer}`, accept: 'application/json', 'content-type': 'application/json', 'user-agent': 'Register/1.0', 'x-pos-id': 'Register', 'x-clover-device-id': env.config.serial, ...init.headers } })
}
const cancelled = (env) => ({ status: 'cancelled', message: env.say('The payment was cancelled on the Clover.', 'Le paiement a été annulé sur le Clover.') })

function outcome(env, payment) {
  if (!payment || !payment.id) return { status: 'waiting' }
  if (payment.result === 'FAIL') return { status: 'declined' }
  if (/^VOID/.test(payment.result) || payment.voidReason) throw env.needsPerson(env.say('This payment was approved and then cancelled.', 'Ce paiement a été approuvé puis annulé.'))
  if (payment.refunds && (payment.refunds.length || (payment.refunds.elements || []).length)) throw env.needsPerson(env.say('This payment was approved and then refunded.', 'Ce paiement a été approuvé puis remboursé.'))
  if (payment.result !== 'SUCCESS') return { status: 'waiting' }
  if (payment.cashbackAmount > 0) throw env.needsPerson(env.say('The customer also took cash back, which this register cannot record.', 'Le client a aussi demandé une remise d’argent, que cette caisse ne peut pas noter.'))
  const card = payment.cardTransaction || {}
  // Clover keeps the tip apart from the amount, and does not repeat the currency.
  return { status: 'approved', reference: payment.externalPaymentId, transactionId: payment.id, chargedCents: payment.amount + (payment.tipAmount || 0), currency: null, cardLast4: card.last4, cardBrand: card.cardType }
}

module.exports = {
  async start(env, p) {
    if (!env.secret('accessToken') || !env.config.serial) throw env.notSent(env.say('The Clover is not fully set up. Nothing was sent.', 'Le Clover n’est pas complètement configuré. Rien n’a été envoyé.'))
    try { await token(env) } catch (e) { throw env.notSent(e.neverSent ? env.say('No internet: the payment was not sent.', 'Pas d’Internet : le paiement n’a pas été envoyé.') : e.message) }
    let res
    try {
      // Clover answers when the customer is done, up to two and a half minutes later.
      res = await call(env, '/v1/payments', {
        method: 'POST', timeoutMs: 165000, headers: { 'idempotency-key': p.reference, 'x-clover-timeout': '150' },
        body: JSON.stringify({ amount: p.amountCents, tipAmount: p.tipCents, final: true, capture: true, externalPaymentId: p.reference })
      })
    } catch (e) {
      if (e.neverSent) throw env.notSent(env.say('No internet: the payment was not sent.', 'Pas d’Internet : le paiement n’a pas été envoyé.'))
      throw e
    }
    if (res.status === 209) return cancelled(env)
    if (res.status === 503) throw env.notSent(env.say('The Clover is busy. Nothing was sent. Finish what is on its screen, then try again.', 'Le Clover est occupé. Rien n’a été envoyé. Terminez ce qui est à l’écran, puis réessayez.'))
    if ([400, 401, 403, 404, 415, 501].includes(res.status)) throw env.notSent(env.say(`Clover refused the request (error ${res.status}). Nothing was sent. Check that Cloud Pay Display is open on the device, and the setup in Settings.`, `Clover a refusé la demande (erreur ${res.status}). Rien n’a été envoyé. Vérifiez que Cloud Pay Display est ouvert sur l’appareil et la configuration dans les Réglages.`))
    if (!res.ok) throw noAnswer(env, res.status) // 500 and 504: Clover itself does not know
    return outcome(env, res.json().payment)
  },

  async check(env, p) {
    const res = await call(env, `/v1/payments/external/${encodeURIComponent(p.reference)}`)
    if (res.status === 404) return { status: 'waiting' }
    if (res.status !== 200) throw noAnswer(env, res.status)
    return outcome(env, res.json().payment)
  },

  async test(env) {
    if (!env.secret('accessToken') || !env.config.serial) throw new Error(env.say('Enter the serial number and the access token first.', 'Entrez d’abord le numéro de série et le jeton d’accès.'))
    const res = await call(env, '/v1/device/ping', { timeoutMs: 25000 })
    if (res.status === 401) throw new Error(env.say('Clover refused the access token. Connect Clover again.', 'Clover a refusé le jeton d’accès. Reconnectez Clover.'))
    if (!res.ok || !res.json().connected) throw new Error(env.say('The Clover did not answer. Open Cloud Pay Display on it, press Start, then try again.', 'Le Clover ne répond pas. Ouvrez-y Cloud Pay Display, appuyez sur Start, puis réessayez.'))
    return (env.config.mode ? env.say('PRETEND MODE: no real money. ', 'MODE FICTIF : pas d’argent réel. ') : '') + env.say('The Clover answered. Do a small real payment to confirm it.', 'Le Clover a répondu. Faites un petit vrai paiement pour confirmer.')
  }
}
