# Card terminal connectors, standard 1

A connector lets the register send an amount to a card terminal and learn the result. It is **one JavaScript file**. The owner adds it in **Settings → Card terminal → Add another terminal**; the app itself does not change.

Helcim is built into the app. These came with it and wait to be added:

| Connector | Countries | What the store needs | How far it is tested |
|---|---|---|---|
| [Square Terminal](../connectors/square.js) | Canada, US | Square account, access token | Pretend server only |
| [Stripe Terminal](../connectors/stripe.js) | Canada, US | Stripe account, a smart reader (S700, S710, WisePOS E) | Pretend server only |
| [Clover](../connectors/clover.js) | Canada, US | Clover device with Cloud Pay Display, an approved Clover developer app | Pretend server only |
| [Moneris Go](../connectors/moneris.js) | Canada | Moneris Go terminal in Cloud mode, and **Moneris must certify the register** before giving production codes | Pretend server only |
| [Global Payments](../connectors/globalpayments.js) | Canada, US | UPA terminal with Meet in the Cloud, GP API app | Pretend server only. Written from their open-source SDK, because their guide could not be read |

"Pretend server" means the tests imitate the company's documented answers. No company's test system, real account or real terminal has been used yet. That is why they are marked `experimental`.

## The file

```js
/* register-terminal
{
  "standard": 1,
  "id": "acme",
  "name": "Acme Pay",
  "version": "1.0.0",
  "author": "Your name",
  "countries": ["CA", "US"],
  "hosts": ["api.acme.com"],
  "experimental": true,
  "fields": [
    { "key": "apiKey", "label": "API key", "labelFr": "Clé API", "secret": true, "help": "Where to find it.", "helpFr": "Où la trouver." },
    { "key": "device", "label": "Terminal number", "labelFr": "Numéro du terminal", "secret": false }
  ]
}
*/
module.exports = {
  async start(env, p) {
    let res
    try {
      res = await env.fetch('https://api.acme.com/sales', {
        method: 'POST',
        headers: { authorization: `Bearer ${env.secret('apiKey')}`, 'content-type': 'application/json' },
        body: JSON.stringify({ device: env.config.device, reference: p.reference, amount: p.amountCents + p.tipCents, currency: env.currency })
      })
    } catch (e) {
      if (e.neverSent) throw env.notSent(env.say('No internet: nothing was sent.', 'Pas d’Internet : rien n’a été envoyé.'))
      throw e
    }
    if (res.status === 400 || res.status === 401) throw env.notSent(env.say('Acme refused the request.', 'Acme a refusé la demande.'))
    if (!res.ok) throw new Error(`Acme ${res.status}`)
    await env.remember(res.json().id)
  },
  async check(env, p) {
    if (!p.note) return { status: 'waiting' }
    const res = await env.fetch(`https://api.acme.com/sales/${p.note}`, { headers: { authorization: `Bearer ${env.secret('apiKey')}` } })
    if (!res.ok) throw new Error(`Acme ${res.status}`)
    const sale = res.json()
    if (sale.state === 'declined') return { status: 'declined' }
    if (sale.state !== 'paid') return { status: 'waiting' }
    return { status: 'approved', reference: sale.reference, transactionId: sale.id, chargedCents: sale.amount, currency: sale.currency, cardLast4: sale.last4, cardBrand: sale.brand }
  },
  async test(env) { return env.say('Connected.', 'Connecté.') }
}
```

The top is plain JSON, read before any code runs. `id` is lowercase letters only; `helcim` and `manual` are taken. `hosts` are exact names, at most 8, without `*`. Field keys are letters only.

## The three functions

**`start(env, p)`** puts the sale on the terminal, **once**. `p` is `{ reference, amountCents, tipCents, askTip }`. `askTip` means the customer may choose a tip on the terminal. Then either:
- return nothing once the company has accepted it: `check` is called every few seconds; or
- if the company only answers when the customer is done, wait and return the outcome (limit: about 3 minutes).

**`check(env, p)`** asks what happened. It must **never** start or repeat a charge. `p` is `{ reference, amountCents, tipCents, startedAt, note }`, where `note` is what `start` remembered, or `null`. It can be called again later, even after a restart.

**`test(env)`** runs when the owner presses *Test connection*. It returns a sentence, or throws one. It must not charge anything.

### Outcomes

| Return | When |
|---|---|
| `{ status: 'waiting' }` | No final answer yet |
| `{ status: 'declined', message? }` | Refused |
| `{ status: 'cancelled', message? }` | Stopped by a person or by time |
| `{ status: 'approved', reference, transactionId, chargedCents, currency, cardLast4, cardBrand }` | Paid |

`chargedCents` is everything taken from the card, tip included. `reference` is the one the **company** sent back, not a copy of `p.reference`, unless its answer can only be about this sale. Use `currency: null` only if the company does not say.

### Errors

The difference between "not sent" and "don't know" is what keeps a customer from being charged twice.

| Throw | Meaning | What the register does |
|---|---|---|
| `env.notSent(message)` | The terminal **certainly** never got it | Offers to try again |
| `env.needsPerson(message)` | The money does not look right | Shows the message, a person decides |
| any other error | Unknown | Asks the person to read the terminal's screen. Never charges again by itself |

If in doubt, throw an ordinary error. A timeout, a dropped connection and a 5xx are always "unknown".

## `env`

| | |
|---|---|
| `config.<key>` / `secret('<key>')` | Your own fields. `''` if empty |
| `currency`, `lang` | `'CAD'` or `'USD'`; `'en'` or `'fr'` |
| `say(en, fr)` | The right language. Both are required, in words for someone who is not technical |
| `fetch(url, { method, headers, body, timeoutMs })` | `body` is text. Gives `{ ok, status, text, json() }`. Redirects are not followed. On a network failure the error has `neverSent: true` only if the request certainly did not leave. Default limit 12 s, at most 180 s |
| `remember(text)` | In `start` only: saved at once, up to 1000 characters. If the company gives an id **before** the terminal is told, remember it then |
| `saveSecret(key, value)` | For companies that renew their keys. Only your own secret fields |

`crypto`, `URLSearchParams` and other browser basics are there too.

## What protects the store

**The code is locked in.** Each connector runs in its own hidden, sandboxed window: no Node, no files, no access to the register, its sales, its customers or another terminal's keys. It has no internet of its own. `env.fetch` is done by the register, over https, and only to `hosts`.

**The keys stay encrypted.** They are kept by the system's key store (the Keychain on a Mac), never in the connector's file, a store file or a log. A connector sees only its own. If a new version wants to contact other servers, its keys are erased and the owner types them again.

**The register does not take its word.** An approval must match the sale's reference, currency and amount, and may not have paid for another sale. Otherwise a person is asked.

**Card numbers stay on the terminal.** Never ask for card data. The register keeps four digits at most, and hides anything in a message that looks like a card number.

**The owner agrees to one exact file.** Its author and servers are shown first. The file is kept in the store's data under its fingerprint, and adding or removing one is written in the activity log.

**What this can't protect from:** a dishonest connector can lie about an approval, or misuse the keys at the company it was made for. Only add one from someone you trust, give it keys with as few rights as possible, and compare the day's card total with the company's report.

## Rules for a connector to be included here

1. Follows this page, in both languages, without dependencies.
2. Is added to the pretend companies in `tests/connectors.test.ts`. Every connector passes the same tests there.
3. `experimental` goes away only after a sale, a decline, a cancellation, a tip on the terminal and an unplugged network cable were tried on a real terminal.

## Not in standard 1

Refunds (done on the terminal, then recorded in the register) and terminals reached through the shop's own network instead of the internet.

## Why these five

Largest by card volume or by use in small shops, with a way for a register to talk to the terminal that anyone can read about, and Canada covered. Sources: [largest US processors, TSG 2026](https://www.digitaltransactions.net/how-top-u-s-acquirers-ranking-changed-following-acquisitions/) and [estimated shares in both countries](https://www.clearlypayments.com/blog/merchant-acquiring-market-share-usa-canada/). Chase is just as large, but no public guide for its terminals was found.
