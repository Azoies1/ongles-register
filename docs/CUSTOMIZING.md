# Making it yours, and still getting updates

There are three places to change things. Use the first one that is enough.

| You want to change | Where | Does an update touch it? |
|---|---|---|
| Prices, taxes, colours, features, receipt text, equipment | In the app, **Settings** and **Services** | Never. It lives in the data folder. |
| The starting point for a new register or a second store | A **store file** (JSON) | Never. It lives in the data folder too. |
| How the register itself works | The code | Yes, so keep your changes in your own fork (below). |

## The data folder (local configuration)

`~/Library/Application Support/<app name>/data`; **Settings → About** shows the exact path.

```
register.db      settings, prices, people, customers, sales
profiles/        your own store files
backups/         automatic copies
updates/         a downloaded update, and the previous version of the app
```

The app in **Applications** can be deleted and replaced at any time. This folder is the store.

## Store files

- **Make one:** Settings → Store → **Save the store file**. It holds settings, services and prices. It never holds sales, people, customers, PINs or API keys.
- **Use one:** in the first-run steps, press **I have a store file**.
- A store file with the same `id` as one that came with the app wins over it.
- In a store file or a spreadsheet, services with the same `card` share one card on the register; `option` is the word on each button. Spreadsheet columns: `card`, `card_fr`, `option`, `option_fr`.
- The format is `Profile` in `src/shared/types.ts`; see `profiles/` for examples. `province` takes any code in `src/shared/regions.ts`.

## Changing the code

1. Fork the repository.
2. Set `"repository": "your-name/your-fork"` in `package.json`. Your registers then update from **your** releases, not ours.
3. Prefer adding files to editing them: a new screen in `modules/`, a new terminal in `adapters/` ([EXTENDING.md](EXTENDING.md)). Merging our changes later is then easy: `git fetch upstream && git merge upstream/main`.

## Publishing an update

1. Raise `version` in `package.json` and merge to `main`.
2. The **Mac app** workflow tests it, builds it and makes a GitHub release. It is not started on a Mac first: run the workflow by hand from the Actions tab for that check. A version that is already published is skipped. Registers look at the latest release, compare the version, and check the file's SHA-256 fingerprint before installing.

So every new version number on `main` goes out to the registers that opted in: merge only what is finished.

**The releases must be public**: registers have no GitHub account. While the repository is private, use **Update from a file**. Anyone who can publish a release can change what runs on every register that opted in, so protect that GitHub account with two-factor sign-in.
