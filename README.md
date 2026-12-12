# Smart I Infratech – CRM

Single-page CRM (leads, follow-ups, quotations/BOQ, GST invoices, partners, audit trail, Excel export).
Frontend = one `index.html` (data in browser localStorage). Optional backend = Google Apps Script (Sheets + Drive).

## Structure
```
index.html                         # the whole app
backend/google_drive_crm_backend.js # Google Apps Script backend (paste into Apps Script)
assets/logo.jpg                    # company logo
```

## Run locally
Just open `index.html` in a browser (needs internet for Tailwind/SheetJS CDN scripts).

## Host on GitHub Pages
1. Push this repo to GitHub.
2. Repo -> Settings -> Pages -> Source: `Deploy from a branch` -> Branch `main` / `(root)` -> Save.
3. Open `https://<username>.github.io/<repo>/`.
(Note: GitHub Pages on a free account needs a **public** repo. Netlify / Vercel can host private repos.)

## Central database (Google Sheets) - so every partner sees the same data
1. script.google.com -> New project -> paste `backend/google_drive_crm_backend.js` -> Deploy -> New deployment -> Web app
   (Execute as: Me, Who has access: Anyone) -> copy the Web App URL (ends with `/exec`).
   After editing the script later: Deploy -> Manage deployments -> Edit -> New version.
2. Open `config.js` and paste the URL into `driveUrl`. Commit/upload it. No secret goes in this file.
3. Everyone signs in with their own CRM username + PIN (checked by the backend against the Partners sheet),
   on any phone or laptop. Leads, quotations, invoices, payments, employees and photos are saved centrally.

How it works: each device pushes only what it changed and adopts everything else from the sheet (refresh every minute,
and when the app is reopened). Only the Primary Admin can delete; deleted rows are archived in the sheet
(`_deleted` = TRUE) and can be restored by clearing that cell. Offline changes sync when the connection returns.

## Bank details
Admin -> Settings -> "Bank & Payment Details". Printed on Tax Invoices; leave blank to hide.

## Security notes
- Default login is `sridhar` / PIN `1234` (kept as requested) - change it before sharing widely.
- Use strong PINs: the Web App URL is public, so the PIN is the only lock (8 wrong tries locks that user for 10 min).
