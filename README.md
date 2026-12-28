# Register

A friendly cash register for salons and small shops. It runs on an ordinary Mac, keeps working when the internet doesn't, and is made for people who don't like computers.

Built first for **Amy Ongles Spa**. The register itself knows nothing about any one store: name, colours, taxes, menu and equipment all live in settings and in a [store profile](profiles/).

## What it does

- **Sell**: services, products, other amounts and gift cards; one tap to say who did the work; discounts, tips, notes; put a bill on hold and come back to it.
- **Get paid**: cash (with change and 5¢ rounding), card, gift card, e-transfer, or any mix.
- **After the sale**: receipts, reprints, partial refunds, tip sharing.
- **Run the day**: starting cash, cash in and out, a guided count at closing.
- **Know your numbers**: sales, taxes, tips, commissions, best sellers; print them or save them for the accountant.
- **Appointments**: shows the Square schedule and turns a booking into a bill in one click.
- **People**: customers with notes and history; a PIN for each team member; a manager's PIN for refunds and large discounts.
- **Add-on: team from Square**, off by default: new people, names and departures follow Square, bookings stay there.
- **English and French**, light and dark, three text sizes, and a practice mode to train in.

- **Shared cards**: “Color Change” once, with a button for Hands and one for Toes. Still one tap.
- **Add-ons** offered once a service that fits is chosen, given to the same person as the service.
- **Canada and the United States**: every province, territory and state, with rates you can edit.
- **Card terminals**: Helcim built in; Square, Stripe, Clover, Moneris and Global Payments can be added (not yet tried on real terminals), or write your own connector.
- **Updates** that install from Settings, by themselves only if the owner says yes.
- **Starting prices** like "55+": the register asks for the final price, with the usual ones as buttons.

## When the internet is down

| | Offline |
|---|---|
| Selling, cash, gift cards, refunds, reports, receipts, drawer | Works normally. Everything is saved on the computer. |
| Appointments | Shows the last saved schedule. |
| Card terminal | The register can't send the amount. Type it on the terminal yourself. Whether the terminal can take cards offline depends on Helcim and the terminal's own connection. |

If the connection drops *during* a card payment, the register never guesses and never charges again by itself. It asks you to look at the terminal's screen.

## Install and set up

See **[docs/SETUP.md](docs/SETUP.md)**. For the team: **[docs/DAILY-GUIDE.md](docs/DAILY-GUIDE.md)** · **[docs/GUIDE-QUOTIDIEN.md](docs/GUIDE-QUOTIDIEN.md)**.

## For developers

Electron 32, SQLite, React, TypeScript. Node 22.

```bash
npm install
npm run dev         # run it
npm test            # money, permissions, printing, card terminal
npm run e2e         # a full day in the real app (needs Playwright; Linux: xvfb-run -a npm run e2e)
npm run dist:mac    # build the Mac installer (on a Mac)
```

How to add a screen, an appointment system or a store: **[docs/EXTENDING.md](docs/EXTENDING.md)**. A card terminal: **[docs/TERMINAL-CONNECTORS.md](docs/TERMINAL-CONNECTORS.md)**. Your own store, your own changes, and updates: **[docs/CUSTOMIZING.md](docs/CUSTOMIZING.md)**.
