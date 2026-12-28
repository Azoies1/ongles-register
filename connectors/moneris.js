/* register-terminal
{
  "standard": 1,
  "id": "moneris",
  "name": "Moneris Go",
  "version": "1.0.0",
  "author": "Register project",
  "countries": ["CA"],
  "hosts": ["ippos.moneris.com", "cloudreceipt.moneris.com", "ippostest.moneris.com", "cloudreceiptct.moneris.com"],
  "experimental": true,
  "fields": [
    { "key": "storeId", "label": "Store ID", "labelFr": "ID du magasin", "secret": false, "help": "Given by Moneris with the API token.", "helpFr": "Fourni par Moneris avec le jeton API." },
    { "key": "apiToken", "label": "API token", "labelFr": "Jeton API", "secret": true },
    { "key": "terminalId", "label": "Terminal ID", "labelFr": "ID du terminal", "secret": false, "help": "8 characters. The terminal must be in Cloud mode.", "helpFr": "8 caractères. Le terminal doit être en mode Cloud." },
    { "key": "integrationCode", "label": "Integration code", "labelFr": "Code d’intégration", "secret": false, "help": "Moneris calls it istConfigCode, and gives it after it has certified the register.", "helpFr": "Moneris l’appelle istConfigCode et le fournit après avoir certifié la caisse." },
    { "key": "mode", "label": "Pretend mode", "labelFr": "Mode fictif", "secret": false, "help": "Leave empty. For developers: test uses the Moneris test system.", "helpFr": "Laissez vide. Pour les développeurs : test utilise le système d’essai de Moneris." }
  ]
}
*/
// Moneris Go, cloud integration with polling: https://developer.moneris.com/moneris-go/docs/cloud-integration
const DECLINED = ['5450', '5464'], CANCELLED = ['5220', '5451', '5452', '5453', '5455'], APPROVED = ['5207', '5211']
// The terminal was never told: bad request, busy, not allowed, wrong keys, or not reachable.
const NOT_SENT = ['5454', '5460', '5461', '5462', '5463', '5466', '5474', '5475', '5476', '5901', '5902', '5903', '5904', '5905', '5908', '5911', '5912', '5913', '5914']

const base = (env) => {
  if (env.config.mode && env.config.mode !== 'test') throw env.notSent(env.say('Pretend mode must be empty or the word test. Fix it in Settings.', 'Le mode fictif doit être vide ou le mot test. Corrigez-le dans les Réglages.'))
  return env.config.mode === 'test' ? 'https://ippostest.moneris.com/v3/Terminal/' : 'https://ippos.moneris.com/v3/Terminal/'
}
/** The documents spell the same field in different ways (statusCode, StatusCode). */
const pick = (o, name) => { const k = Object.keys(o || {}).find((x) => x.toLowerCase() === name.toLowerCase()); return k === undefined ? undefined : o[k] }
const stamp = () => new Date().toISOString().slice(0, 19).replace('T', ' ')

const send = (env, request) => env.fetch(base(env), {
  method: 'POST', headers: { 'content-type': 'application/json' }, timeoutMs: 30000,
  body: JSON.stringify({ apiVersion: '3.0', apiToken: env.secret('apiToken'), storeId: env.config.storeId, istConfigCode: env.config.integrationCode, polling: 'true', dataId: request.idempotencyKey, dataTimestamp: stamp(), data: { request: [{ ...request, terminalId: env.config.terminalId }] } })
})
/** One flat object, whichever level the answer put a field on. */
function read(res) {
  const body = res.json(), receipt = pick(body, 'receipt') || body
  const list = pick(pick(receipt, 'data'), 'response')
  const row = { ...receipt, ...((Array.isArray(list) ? list[0] : list) || {}) }
  return (name) => pick(row, name)
}
const ready = (env) => env.secret('apiToken') && env.config.storeId && env.config.terminalId && env.config.integrationCode

module.exports = {
  async start(env, p) {
    if (!ready(env)) throw env.notSent(env.say('The Moneris terminal is not fully set up. Nothing was sent.', 'Le terminal Moneris n’est pas complètement configuré. Rien n’a été envoyé.'))
    let res
    try { res = await send(env, { action: 'purchase', idempotencyKey: p.reference, orderId: p.reference, totalAmount: String(p.amountCents + p.tipCents), safAllowed: 'false' }) } catch (e) {
      if (e.neverSent) throw env.notSent(env.say('No internet: the payment was not sent.', 'Pas d’Internet : le paiement n’a pas été envoyé.'))
      throw e
    }
    const get = read(res), url = get('receiptUrl')
    const codes = [get('statusCode'), ...(get('errorDetails') || []).map((x) => pick(x, 'errorCode'))].map(String)
    if (codes.some((c) => c === '5461' || c === '5904')) throw env.notSent(env.say('The terminal is busy. Nothing was sent. Finish what is on its screen, then try again.', 'Le terminal est occupé. Rien n’a été envoyé. Terminez ce qui est à l’écran, puis réessayez.'))
    // 5915: Moneris already has this sale, so it may be on the screen.
    if (!codes.includes('5915') && codes.some((c) => NOT_SENT.includes(c))) throw env.notSent(env.say(`Moneris did not accept the request (code ${codes.join(', ')}). Nothing was sent. Check that the terminal is on, and the setup in Settings.`, `Moneris n’a pas accepté la demande (code ${codes.join(', ')}). Rien n’a été envoyé. Vérifiez que le terminal est allumé et la configuration dans les Réglages.`))
    if (!res.ok || !url) throw new Error(`Moneris ${res.status} ${codes.join(', ')}`)
    await env.remember(url)
  },

  async check(env, p) {
    // Without the receipt address only the terminal knows: sending the sale again could start a second one.
    if (!p.note) return { status: 'waiting' }
    const res = await env.fetch(p.note)
    if (!res.ok) throw new Error(`Moneris ${res.status}`)
    const get = read(res), code = String(get('statusCode'))
    if (String(get('completed')).toLowerCase() !== 'true') return { status: 'waiting' }
    if (DECLINED.includes(code)) return { status: 'declined' }
    if (CANCELLED.includes(code)) return { status: 'cancelled' }
    const cents = (name) => Number(get(name) || 0), sent = p.amountCents + p.tipCents
    const wrong = (en, fr) => env.needsPerson(env.say(`${en} Check the terminal and your Moneris account.`, `${fr} Vérifiez le terminal et votre compte Moneris.`))
    if (!APPROVED.includes(code)) throw wrong(`Moneris gave an unexpected result (code ${code}).`, `Moneris a donné un résultat inattendu (code ${code}).`)
    if (cents('surcharge') || cents('creditSurcharge') || cents('cashBack')) throw wrong('A surcharge or cash back was added, which this register cannot record.', 'Des frais ou une remise d’argent ont été ajoutés, que cette caisse ne peut pas noter.')
    // The documents do not say if approvedAmount holds a tip typed on the terminal. If it seems left out, ask.
    if (cents('tipAmount') > 0 && cents('approvedAmount') === sent) throw wrong('The tip and the approved amount do not add up.', 'Le pourboire et le montant approuvé ne concordent pas.')
    return { status: 'approved', reference: get('orderId'), transactionId: String(get('transactionId') || ''), chargedCents: cents('approvedAmount'), currency: 'CAD', cardLast4: String(get('maskedPan') || '').slice(-4), cardBrand: get('cardName') }
  },

  async test(env) {
    if (!ready(env)) throw new Error(env.say('Fill in the four boxes first.', 'Remplissez d’abord les quatre cases.'))
    const get = read(await send(env, { action: 'getDeviceInfo', idempotencyKey: crypto.randomUUID() }))
    const code = String(get('statusCode'))
    if (!['5201', '5207', '5209'].includes(code)) throw new Error(env.say(`Moneris answered with code ${code}. Check the four boxes and that the terminal is on.`, `Moneris a répondu avec le code ${code}. Vérifiez les quatre cases et que le terminal est allumé.`))
    return (env.config.mode ? env.say('PRETEND MODE: no real money. ', 'MODE FICTIF : pas d’argent réel. ') : '') + env.say('Moneris accepted the keys. Do a small real payment to confirm it.', 'Moneris a accepté les clés. Faites un petit vrai paiement pour confirmer.')
  }
}
