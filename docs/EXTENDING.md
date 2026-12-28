# Extending the register

```
src/shared     types, the API between screens and data, prices, permissions
src/main       data, hardware, integrations   (services/ one file per area, adapters/ one per brand)
src/renderer   screens                        (modules/ one folder per screen, ui/ shared parts)
profiles       one JSON file per store
connectors     one file per card terminal company, added by the store if it wants it
```

**A new store** — Set one up in the app and press Settings → Store → **Save the store file**, or copy `profiles/default.json`. See [CUSTOMIZING.md](CUSTOMIZING.md). A price of `null` means "ask at the register". No code.

**A new screen**
1. Add its id to `ModuleId` in `src/shared/types.ts` and to `modules` in `src/shared/defaults.ts`.
2. Make `src/renderer/modules/<id>/index.tsx`, exporting a `ScreenModule`.
3. List it in `src/renderer/modules/index.ts`. It appears in the side bar and can be switched off in Settings.
4. If it needs data: add channels to `src/shared/api.ts`, say who may use them in `permissions.ts`, write a service, and add it to `src/main/router.ts`. TypeScript refuses to build until all of that agrees.

**A new card terminal** — Write a connector: one file that a store adds without changing the app. See [TERMINAL-CONNECTORS.md](TERMINAL-CONNECTORS.md). To build one into the app instead, implement `TerminalAdapter` (`src/main/adapters/types.ts`) and list it in `adapters/terminals/index.ts`. Settings builds its form from the adapter's `fields`. Read the rules in that file first: `NotSentError` only when the request *certainly* never left.

**A new appointment system** — Same idea with `AppointmentAdapter`. **A new team list**: `TeamAdapter`; it shows up under Settings → Features → Add-ons.

**A database change** — Append to `migrations` in `src/main/db/schema.ts`. Never edit an old step: stores already ran it.

## Before making this public

- Choose a licence (for example MIT) and add `LICENSE`.
- Set `repository` in `package.json` to the public address, so updates work.
- Decide whether `profiles/amy-ongles-spa.json` stays.
- API keys are never in the code: they're encrypted on each computer.
