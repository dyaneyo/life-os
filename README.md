# Life OS

Personal dashboard: Income vs salary, Money, Projects, Files. Static front end plus one Node function and Postgres. Deploys on Vercel.

## Deploy on Vercel

1. Vercel → Add New → Project → import this GitHub repo. No build settings needed.
2. Project → Storage → Create Database → Neon (Postgres, free plan) → connect it to this project. This adds `DATABASE_URL`.
3. Project → Settings → Environment Variables → add `APP_PASSWORD` (long, unique). Add `ANTHROPIC_API_KEY` to let the Money box understand full sentences (without it, the box falls back to one balance at a time). Optional: `SESSION_SECRET` (random string), `LIFEOS_TZ` (default `Europe/Bucharest`).
4. Deployments → Redeploy. Open the site, sign in, go to Files and upload the CSVs or the zip.

Tables are created on first use. Financial data lives only in the database, never in this repo.

## Local

```
npm install
DATABASE_URL=postgres://... APP_PASSWORD=... node server.js
```

## Privacy

- Every API route needs the password cookie (HttpOnly, SameSite=Strict, 30 days). The page itself holds no data.
- `noindex` headers, no analytics, no third-party scripts or fonts.
- `.gitignore` blocks CSV, zip, db, env files and backups. Never commit financial data or tokens.

## Notes in your own words

The box on the Money tab sends the sentence, plus account names, debt terms, open payments and project names, to Claude (Anthropic API, model `claude-opus-5-5`). Claude proposes changes; nothing is saved until you tick and press Save.
