// Vercel serverless push fan-out — source copy. In the export zip this ships as api/push-send.js.
// Called by the app (fire-and-forget) right after a quote/ticket is filed.
// Env vars (Vercel dashboard, never in the browser):
//   VAPID_PUBLIC_KEY, VAPID_PRIVATE_KEY, VAPID_SUBJECT (e.g. mailto:you@email.com),
//   SUPABASE_URL, SUPABASE_SERVICE_KEY (service_role, NOT the anon key)
import webpush from "web-push";

export default async function handler(req, res) {
  try {
    if (req.method !== "POST") return res.status(405).json({ error: "POST only" });
    const { type, title, body } = req.body || {};
    const { VAPID_PUBLIC_KEY, VAPID_PRIVATE_KEY, VAPID_SUBJECT, SUPABASE_URL, SUPABASE_SERVICE_KEY } = process.env;
    if (!VAPID_PUBLIC_KEY || !VAPID_PRIVATE_KEY || !SUPABASE_URL || !SUPABASE_SERVICE_KEY)
      return res.status(500).json({ error: "push env vars missing (VAPID_PUBLIC_KEY, VAPID_PRIVATE_KEY, SUPABASE_URL, SUPABASE_SERVICE_KEY)" });
    const r = await fetch(`${SUPABASE_URL}/rest/v1/push_subs?select=endpoint,p256dh,auth`, {
      headers: { apikey: SUPABASE_SERVICE_KEY, Authorization: `Bearer ${SUPABASE_SERVICE_KEY}` },
    });
    if (!r.ok) return res.status(500).json({ error: "subs fetch " + r.status });
    const subs = await r.json();
    if (!subs.length) return res.status(200).json({ ok: true, sent: 0, note: "no subscribed devices" });
    const payload = JSON.stringify({
      title: title || (type === "ticket" ? "🛠️ Bagong support ticket" : "📋 Bagong quote request"),
      body: body || "",
      tag: `${type || "update"}-${Date.now()}`,
      url: "/",
    });
    const vapidDetails = {
      subject: VAPID_SUBJECT || "mailto:dna.rj2.integration@gmail.com",
      publicKey: VAPID_PUBLIC_KEY,
      privateKey: VAPID_PRIVATE_KEY,
    };
    let sent = 0;
    const dead = [];
    await Promise.all(subs.map(async (s) => {
      try {
        await webpush.sendNotification(
          { endpoint: s.endpoint, keys: { p256dh: s.p256dh, auth: s.auth } },
          payload,
          { vapidDetails, TTL: 120 }
        );
        sent++;
      } catch (e2) {
        if (e2?.statusCode === 404 || e2?.statusCode === 410) dead.push(s.endpoint); // expired subscription
      }
    }));
    for (const ep of dead) {
      try {
        await fetch(`${SUPABASE_URL}/rest/v1/push_subs?endpoint=eq.${encodeURIComponent(ep)}`, {
          method: "DELETE",
          headers: { apikey: SUPABASE_SERVICE_KEY, Authorization: `Bearer ${SUPABASE_SERVICE_KEY}` },
        });
      } catch {}
    }
    return res.status(200).json({ ok: true, sent, pruned: dead.length });
  } catch (e) {
    return res.status(500).json({ error: String(e?.message || e) });
  }
}
