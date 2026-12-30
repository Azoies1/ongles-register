# Reports on your phone (add-on)
The register stays the main record. It sends each day's totals to a small private website that belongs to the store; owners and managers sign in there from any phone or computer. Nothing on the internet can reach into the register.

**What goes online:** totals per day, by hour, payment type, tax, category and service, and each person's name, sales, tips and commission.
**What never does:** clients, single sales, card details, PINs, keys.

Before real figures go online, check your privacy rules. In Quebec, Law 25 asks for a written privacy assessment when staff information is stored outside the province.

## Set up the website (once, on Cloudflare's free plan)
1. In this folder: `npm ci`, then
   ```
   npx wrangler deploy -c src/website/wrangler.jsonc
   npx wrangler d1 execute register-reports --remote --file src/website/schema.sql -c src/website/wrangler.jsonc
   ```
   Until step 2 is done the website answers "no" to everyone.
2. In Cloudflare: **Workers & Pages → register-reports → Access**, protect it, and allow the email address of each owner and manager. They see the same reports.
3. Open the address and sign in. It shows made-up sales until a register is connected.

## Connect the register
1. In Cloudflare: **Zero Trust → Access controls → Service credentials**, create a service token. Add a policy to the website with the action **Service Auth** that includes this token. Note when the token expires: sending stops that day.
2. In the register: **Settings → Features → Add-ons → Reports on your phone → Set it up**. Paste the address and both parts of the key, then **Send now**.

The register looks for changes every 30 seconds. Without internet the days wait and go out later. A tip or service shared again later corrects its day.

- **To send everything again** (for example after restoring a backup): turn the add-on off, wait a minute, turn it on.
- **To remove everyone's data from the website**: delete the `register-reports` database in Cloudflare.

## Try it on your computer
`npm run website`, then `npx wrangler dev -c src/website/wrangler.jsonc`. Without Access in front, it answers 403; `tests/website.test.ts` shows how a signed-in request looks.
