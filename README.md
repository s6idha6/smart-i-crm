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

## Google Drive backend (optional)
1. Go to script.google.com -> New project -> paste `backend/google_drive_crm_backend.js`.
2. The `API_SECURITY_KEY` in that file is your secret. Change it if you like (or set a Script Property named `API_SECURITY_KEY`).
3. Deploy -> New deployment -> Web app -> Execute as: Me, Access: Anyone -> copy the Web App URL (ends with `/exec`).
   After any later script edit: Deploy -> Manage deployments -> Edit -> New version.
4. In the CRM click the "Drive Offline" chip -> paste the Web App URL **and the same security key** -> Test -> Save.
   (Each browser/device needs this once; the key is not stored in `index.html`.)

How sync works: on login the CRM pulls the latest from Google Sheets; every change is pushed automatically ~5 s later
(Leads, Quotations, Employees, Audit log, company/bank details, partners). Site photos are stored in Drive.
Limitation: deleting a record locally does not delete it from the Sheet, and the cloud copy wins on pull.

## Bank details
Admin -> Settings -> "Bank & Payment Details". Printed on Tax Invoices; leave blank to hide.

## Security notes
- Default login is `sridhar` / PIN `1234` (kept as requested) - change it before sharing widely.
- The security key lives in the backend file, so prefer a **private** repo.
