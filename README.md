# DNA-RJ2 Solar — company profile site

Static site (HTML + `src/`) + one Vercel serverless function (`api/livekit-token.js`) for video-call tokens.

Technology stack: Perchance Editor (develop), GitHub (manage), Vercel (host), Supabase (database), LiveKit Cloud (video calls), MGit (push from Android), WebAuthn (passkeys).

## Push with MGit, deploy with Vercel
1. MGit: clone your GitHub repo, copy this zip's contents in, commit, push.
2. Vercel: Import Project from GitHub (no build command needed — static).
3. Vercel > Settings > Environment Variables, add:
   - `LIVEKIT_API_KEY`, `LIVEKIT_API_SECRET`, `LIVEKIT_URL` (e.g. `wss://xxx.livekit.cloud`)
4. In the app: Profile tab > Backend keys — paste the Supabase URL + anon key, LiveKit URL, and token endpoint (default `/api/livekit-token`), then Save. Keys stay in the visitor's browser.

Supabase tables needed (`quotes`, `tickets`, `clients`, `call_rooms`) — see SQL in `src/SPEC.md` / `src/db.js`.
