# Setting up the register

Allow about an hour. Do it on a quiet day, before relying on it.

## 1. The Mac

Any Intel Mac on **macOS 10.15 (Catalina)** or newer. A 2013 iMac can run Catalina: Apple menu → About This Mac shows the version, and Software Update installs it. Newer Apple-chip Macs work too, through Rosetta.

Electron 32 is the last version that supports Catalina, and it no longer gets security updates. Use this Mac as a register, not for everyday web browsing or email.

## 2. Install

1. Get the app: use the `.zip` you were given, or download it from the project's **Releases** page on GitHub. Double-click it.
2. Drag **Register** into **Applications**.
3. The first time only: hold **Control**, click Register, choose **Open**, then **Open** again. macOS asks because the app isn't signed with a paid Apple certificate.
4. Follow the seven steps: language, kind of store, store details, province or state, services and prices, owner, done. Have your price list nearby.

## 3. Printer and cash drawer (Rongta RP332 + Syson 13")

The drawer has no plug for the computer. Its cable goes into the **printer** (socket marked DK or with a drawer symbol). The printer tells it to open.

**Network cable (recommended)**
1. Connect the printer to the internet box (router) with a network cable. The internet itself can be down; the printer still works.
2. Turn the printer off. Hold **FEED**, turn it on, release after a few seconds. It prints a page showing its **IP address**.
3. In **Settings → Printer & drawer**, choose Network cable and type that address. The port is 9100.
4. Press **Print a test page**, then **Open the drawer**.
5. Ask whoever manages the router to reserve that address for the printer, so it doesn't change.

**USB cable**: connect it, choose USB cable, **Search for the printer**, then **Use this one**. The register prints straight to it: no administrator password, and no printer to add in the Mac's settings. An entry marked *Old entry* is left over from an earlier installation.

| Problem | Try |
|---|---|
| Accents look wrong | Advanced → code page. The test page number for WPC1252 is the one you want. Or turn accents off. |
| Prints, but the drawer stays shut | Check the drawer's cable is in the printer and the key isn't in the locked position. Then change the drawer pin under Advanced. |

## 4. Helcim Smart Terminal

It works right away in **manual mode**: type the amount on the terminal, then press Approved or Declined.

To have the register send the amount:
1. In your Helcim account, open **All Tools → Integrations → API Access Configuration** and create one with **General: Read**, **Settings: Read** and **Transaction Processing: Admin**. *Admin* is what allows refunds; with *Positive Transaction* the register can only take payments. Copy the token and paste it only into the register.
2. Turn on **API mode** on the terminal and note its device code.
3. Enter both in **Settings → Card terminal → Helcim**, then **Test connection**.
4. **Do a real $1 sale, then refund it from Receipts**, before using it with customers. Try one declined card, and one payment with a tip added on the terminal.

**Refunds** go back to the original card from **Receipts → Refund**, with a manager's PIN.
- Until Helcim closes the day (usually 5 PM), it can only give back the whole payment, tip included. After that, any part of it.
- Interac and other debit: once the day is closed, the customer must be there to tap or insert the same card on the terminal.
- A card payment that was typed on the terminal by hand can't be refunded from the register. Refund it in Helcim or on the terminal, then record it.
- If the internet drops during a refund, the register looks for it in Helcim and never sends it twice.

## 5. Square Appointments

1. At developer.squareup.com, sign in with the store's Square account, create an application, and copy the **production access token**.
2. Paste it in **Settings → Appointments → Square**, then **Test connection** and **Sync now**.

The register only reads the schedule. Change bookings in Square as usual. Square may require a paid Appointments plan for some of this access.

### Add-on: the same team as in Square

Off unless you turn it on. It is separate from bookings and works without them.

1. In the [Square Developer Console](https://developer.squareup.com/apps), create an application (any name). Open it, choose **Credentials**, then **Production**, and **Show** the access token. It gives full access to the Square account: paste it only into the register, never in a message.
2. In the register: **Settings → Features → Add-ons → Team from Square**, then **Set it up**, paste the token, **Save**, **Update the team now**.
3. Open **Team**. If someone is there under a shorter name, say who they are. Then give new people a PIN.

| In Square | In the register, within half an hour |
|---|---|
| Someone is added | They appear as staff, without a PIN |
| A name changes | It changes here too; past sales stay with the person |
| Someone is deactivated | They can't sign in, and their PIN is erased. Sales, tips and reports stay. Someone at the register at that moment can finish first |
| They are activated again | They are back, and need a new PIN |
| An owner is deactivated | Nothing, except a note on the Team screen: only a person can remove an owner |

Nothing is ever changed in Square. Without internet, the team stays as it is.

## 6. Backups

The register backs itself up every few hours on the same Mac. That doesn't help if the Mac breaks, so choose a second place in **Settings → Backups**: a USB key that stays plugged in, or an iCloud Drive folder.

## 7. Updates

**Settings → Updates**. Nothing is downloaded unless you ask.

- **Get updates automatically** (off by default): new versions download in the background. When one is ready, a small **Update ready** card appears on whatever screen is open, never during a payment: **Update now** installs it and opens the register again with the same bill, **Later** reminds you in 2 hours. If nobody presses it, it is installed the next time the register opens. A lost connection only pauses the download.
- **Look for an update**: do it by hand.
- **Update from a file**: choose the `Register-…-mac.zip` or `Register-…-x64.zip` you were given.

The register must be in the **Applications** folder. A backup is made first, and the previous app is kept in the data folder under `updates/previous.app`. Prices, sales, people and settings are never touched.

## 8. Before opening day

- [ ] Prices checked in **Services**. The first four categories stay in sight on the register, the others go under **More**: put the busiest ones first
- [ ] Taxes and registration numbers checked with your accountant
- [ ] A PIN for each person
- [ ] Test receipt printed, drawer opens
- [ ] Real card test done
- [ ] Second backup place chosen
- [ ] Everyone has tried **Practice mode**
- [ ] First week: compare the day's totals with Helcim each evening
