# Register — working notes
Offline-first, modular cash register (Electron 32 + SQLite + React). Generic core; a store is only a file in `profiles/`.
Never hard-code a store name or price in `src/`. Tax rates live only in `src/shared/regions.ts`.

- Electron stays on 32.x: it is the last line that runs on macOS 10.15 (the newest macOS a 2013 iMac can run).
- Money is integer cents. Times are ISO UTC strings; days are computed in local time.
- `src/shared` contracts (types, api, permissions, pricing) · `src/main` data + hardware · `src/renderer` screens.
- Screens call `src/shared/api.ts` channels only. Permissions are enforced in `src/main/router.ts`, not in the screens.
- Expected failures: throw `AppError(code, english, french)`, written for someone who is not technical: say what to do next.
- Sales are permanent (SQL triggers). A correction is a refund. Multi-step writes go in `db.transaction`.
- Migrations: append to `src/main/db/schema.ts`, never edit a shipped step.
- `ctx.approvedBy` is valid only during the synchronous start of a handler: read it / audit before any `await`.
- `connectors/*.js` are untrusted code: they run only in `src/main/sandbox.ts` and follow docs/TERMINAL-CONNECTORS.md. The register checks every approval itself (`standard.ts`).
- A card charge is never retried automatically. See `src/main/adapters/types.ts`.
- `npm test`, `npm run typecheck`, `npm run e2e` (Linux: `xvfb-run -a npm run e2e`).
- Updates replace only the app. Anything a store owns goes in the data folder. Nothing contacts the update server unless `updates.auto` is on or a person asks.
- A new `version` on `main` is published to every register that opted in (`mac-app.yml`). Raise it only for finished work; never lower or reuse one.
- Keep code small and plain: no extra dependencies, no abstraction with one user.
