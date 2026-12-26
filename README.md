# Budget

A monthly budget app for the phone and the computer. It installs from the browser, works offline, syncs between devices and imports spreadsheet exports from Emma.

There is no build step. The app is `index.html`, plus fonts, icons, a manifest and `sw.js` for offline use.

## Your data

Nothing personal is in this repository, and nothing personal should ever be committed to it. Everything is saved on the device and synced to a Supabase project, where the database rules limit each person to their own rows. Bills, debts, first limits and expected income are kept in the `plan` row in the signed-in person's account, and can be changed in the app. Its fields are described at the top of the script in `index.html`.

## Setting up sync

1. Run `supabase/budget.sql` in a Supabase project.
2. Put the project's URL and **publishable** key in `config.js`. Both are safe to publish. Never add a secret key.
3. Put the same URL in the `Content-Security-Policy` line of `index.html`.

There is no sign-up in the app. It uses sign-ins that already exist in the project.

## Linking a bank (optional)

`supabase/functions/bank` reads payments from HSBC and Barclays through [Enable Banking](https://enablebanking.com/docs/api/linked-accounts/), which is free for your own accounts. It is read only.

1. Deploy the function with JWT checking off, because the bank sends you back to it. It checks sign-ins itself.
2. Register a production application at Enable Banking with the function's address as the redirect URL, and link your own accounts to it.
3. Save its application ID and private key as the project secrets `BANK_APP_ID` and `BANK_KEY`. Never put either in this repository.

Payments from other banks come in as statement files. Payments already imported from somewhere else are matched by amount, date and name, and skipped.

## Good to know

- Other pages on the same `github.io` address share the browser's storage. Everything this app saves there starts with `budget:`, and its offline cache starts with `budget-`.
- Changes save on the device first and wait until it's online. The database merges them entry by entry, so edits made on two devices are both kept. If both changed the same entry, the last one to sync wins.
- After changing an icon, a font, `config.js` or the spreadsheet reader, raise the number in `CACHE` in `sw.js` so phones fetch the new copy.
- `xlsx.full.min.js` is SheetJS 0.18.5 (Apache 2.0), kept here so imports work offline.
