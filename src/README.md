# Stack starter — Perchance + GitHub + Vercel + Supabase + LiveKit + WebAuthn

Technology stack: Perchance Editor (develop), GitHub (manage), Vercel (host), Supabase (database), LiveKit Cloud (video calls), MGit (push from Android), WebAuthn (passkeys).

Durable app code lives here in `src/` so the Perchance preview and the Vercel deploy share the same files.

## Layout
- `index.html` (repo root) — Perchance body-fragment. App shell only, no business logic.
- `main.pjs` — Perchance lists. Kept minimal; real logic is in `src/` for portability.
- `src/app.js` — boot + UI wiring.
- `src/config.js` — runtime config (Supabase URL/anon key, LiveKit URL/token endpoint). Stored in `localStorage`, overridable via `?supabaseUrl=…` query params or `window.__APP_CONFIG`.
- `src/supabase-client.js` — lazy `@supabase/supabase-js` from esm.sh.
- `src/livekit-client.js` — lazy `livekit-client` from esm.sh.
- `src/webauthn.js` — passkey register/login (no secrets, works offline, optionally persists to Supabase).
- `src/styles.css` — app styles.
- `src/server/livekit-token.js` — source for the Vercel serverless token mint (`api/livekit-token.js` in the zip).
- `src/SPEC.md` — what the site should actually do (still TBD — tell me).

## Perchance preview vs Vercel
- Preview loads `src/*.js` by relative path — same as Vercel static hosting.
- `index.html` here is a body fragment. The export builder wraps it into a full `<!doctype html>` for the zip.
- Never put secrets in `src/`, `index.html`, or `main.pjs` — all are public. Supabase `service_role`, LiveKit API secret → Vercel env vars only.

## MGit note
- MGit (Android Git client) works like any Git client: clone the GitHub repo, edit, commit, push. Vercel redeploys on push.
- Keep one branch (`main`) as the deploy branch until the app stabilizes.
