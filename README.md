# Finance Tracker

A minimal personal finance tracker. One list of entries, each marked **Surviving** (essentials), **Living** (lifestyle) or **Income**, with:

- headline numbers for the selected month or all months
- monthly cashflow (Surviving + Living columns, Earned line)
- a pie of where the money went
- savings balances in any currency
- a phone layout that can be installed to the home screen

Data is stored in **Cloud Firestore** under your Google account. Each person can only read and write their own data (`firestore.rules`). Firestore also keeps a copy in the browser, so the app opens instantly and works offline.

Live site: https://kyryv.github.io/finance_tracking/

## Backups

- **Download backup** (in the footer) saves everything as a `.json` file.
- **Restore from backup…** replaces all data in your account with the contents of a backup file. Use it to move data in, or to undo a mistake.
- **Export to Excel (CSV)** gives a spreadsheet of all entries.
- `tools/export-local-db.js` converts a database from the old desktop version (`finance.db`) into a backup file you can restore.

Backup files contain your personal data. Keep them out of this repository (`.gitignore` already excludes `finance-backup-*.json`).

## Setting up your own Firebase project

1. Go to the [Firebase console](https://console.firebase.google.com/) and click **Create a project**. Google Analytics is not needed.
2. **Build → Authentication → Get started → Sign-in method → Google → Enable.**
3. **Authentication → Settings → Authorized domains → Add domain**, then enter the host the site is served from, for example `yourname.github.io`.
4. **Build → Firestore Database → Create database.** Pick a location near you and start in **production mode**.
5. **Firestore → Rules**: paste the contents of `firestore.rules`, then click **Publish**.
6. **Project settings → Your apps → Web (`</>`)**: register an app, then copy the `firebaseConfig` values into `firebase-config.js`.

These config values are not secrets. Access is protected by sign-in and the rules.

## Running locally

Serve the folder over HTTP, for example with `npx serve .`. `localhost` is an authorized domain by default.

## Files

| File | Purpose |
|---|---|
| `index.html`, `style.css`, `app.js` | The page and its UI logic |
| `store.js` | Google sign-in, Firestore reads and writes, backup and restore |
| `firebase-config.js` | Your Firebase project's web config |
| `firestore.rules` | Database security rules (owner-only access, field validation) |
| `sw.js`, `manifest.webmanifest`, `icons/` | Offline shell and home-screen install |
| `tools/make-icons.js` | Regenerates the icon PNG and ICO files |
| `tools/export-local-db.js` | Converts an old desktop database into a backup file |
