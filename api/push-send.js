// Vercel serverless push fan-out — source copy. In the export zip this ships as api/push-send.js.
// Called by the app (fire-and-forget) right after a quote/ticket is filed.
// ZERO dependencies: pure Node crypto (RFC8291 aes128gcm + VAPID ES256).
// Env vars (Vercel dashboard, never in the browser):
//   VAPID_PUBLIC_KEY, VAPID_PRIVATE_KEY, VAPID_SUBJECT (e.g. mailto:you@email.com),
//   SUPABASE_URL, SUPABASE_SERVICE_KEY (service_role, NOT the anon key)
import crypto from "node:crypto";

const b64u = (buf) => Buffer.from(buf).toString("base64").replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
const unb64u = (s) => Buffer.from(String(s).replace(/-/g, "+").replace(/_/g, "/"), "base64");

// HKDF-Expand only (PRK already extracted), RFC5869 §2.3.
function hkdfExpand(prk, info, len) {
  const parts = [];
  let t = Buffer.alloc(0);
  for (let i = 1; Buffer.concat(parts).length < len; i++) {
    t = crypto.createHmac("sha256", prk).update(Buffer.concat([t, info, Buffer.from([i])])).digest();
    parts.push(t);
  }
  return Buffer.concat(parts).slice(0, len);
}

// RFC8291 §3.4 aes128gcm single-record encryption. Returns the full request body.
function encryptPush(serverPubB64u, authB64u, data) {
  const uaPub = unb64u(serverPubB64u);
  const auth = unb64u(authB64u);
  const ecdh = crypto.createECDH("prime256v1");
  ecdh.generateKeys();
  const asPub = ecdh.getPublicKey();
  const shared = ecdh.computeSecret(uaPub);
  const hmac = (key, ...parts) => crypto.createHmac("sha256", key).update(Buffer.concat(parts)).digest();
  // 1. Combine ECDH + auth secrets into IKM (NOT directly into CEK/nonce!).
  const prkKey = hmac(auth, shared);
  const keyInfo = Buffer.concat([Buffer.from("WebPush: info\0", "utf8"), uaPub, asPub]);
  const ikm = hmac(prkKey, Buffer.concat([keyInfo, Buffer.from([0x01])]));
  // 2. RFC8188 KDF keyed by the per-message salt.
  const salt = crypto.randomBytes(16);
  const prk = hmac(salt, ikm);
  const cek = hmac(prk, Buffer.concat([Buffer.from("Content-Encoding: aes128gcm\0", "utf8"), Buffer.from([0x01])])).slice(0, 16);
  const nonce = hmac(prk, Buffer.concat([Buffer.from("Content-Encoding: nonce\0", "utf8"), Buffer.from([0x01])])).slice(0, 12);
  const cipher = crypto.createCipheriv("aes-128-gcm", cek, nonce);
  const padded = Buffer.concat([Buffer.from(data, "utf8"), Buffer.from([0x02])]);
  const ct = Buffer.concat([cipher.update(padded), cipher.final(), cipher.getAuthTag()]);
  const header = Buffer.concat([salt, Buffer.from([0x00, 0x00, 0x10, 0x00]), Buffer.from([0x41]), asPub]);
  return Buffer.concat([header, ct]);
}

function vapidAuthHeader(endpoint, subject, pubB64u, privB64u) {
  const aud = new URL(endpoint).origin;
  const exp = Math.floor(Date.now() / 1000) + 12 * 3600;
  const h = b64u(JSON.stringify({ typ: "JWT", alg: "ES256" }));
  const p = b64u(JSON.stringify({ aud, exp, sub: subject }));
  const signingInput = `${h}.${p}`;
  const e = crypto.createECDH("prime256v1");
  e.setPrivateKey(unb64u(privB64u));
  const pub = e.getPublicKey();
  const jwk = {
    kty: "EC", crv: "P-256",
    x: b64u(pub.slice(1, 33)), y: b64u(pub.slice(33, 65)), d: privB64u,
  };
  const key = crypto.createPrivateKey({ key: jwk, format: "jwk" });
  const sig = crypto.sign("sha256", Buffer.from(signingInput), { key, dsaEncoding: "ieee-p1363" });
  return `vapid t=${signingInput}.${b64u(sig)}, k=${pubB64u}`;
}

export default async function handler(req, res) {
  try {
    if (req.method !== "POST") return res.status(405).json({ error: "POST only" });
    const { type, title, body, image } = req.body || {};
    console.log(`[push-send] ${type || "?"}: ${title || ""}${image ? " +img" : ""}`);
    const { VAPID_PUBLIC_KEY, VAPID_PRIVATE_KEY, VAPID_SUBJECT, SUPABASE_URL, SUPABASE_SERVICE_KEY } = process.env;
    if (!VAPID_PUBLIC_KEY || !VAPID_PRIVATE_KEY || !SUPABASE_URL || !SUPABASE_SERVICE_KEY)
      return res.status(500).json({ error: "push env vars missing (VAPID_PUBLIC_KEY, VAPID_PRIVATE_KEY, SUPABASE_URL, SUPABASE_SERVICE_KEY)" });
    const r = await fetch(`${SUPABASE_URL}/rest/v1/push_subs?select=endpoint,p256dh,auth`, {
      headers: { apikey: SUPABASE_SERVICE_KEY, Authorization: `Bearer ${SUPABASE_SERVICE_KEY}` },
    });
    if (!r.ok) return res.status(500).json({ error: "subs fetch " + r.status });
    const subs = await r.json();
    console.log(`[push-send] subs: ${subs.length}`);
    if (!subs.length) return res.status(200).json({ ok: true, sent: 0, note: "no subscribed devices" });
    // Server test ("ping"): body-less push — no encryption involved.
    // If this arrives but data pushes don't, the payload crypto is the culprit.
    const isPing = type === "ping";
    const payload = JSON.stringify({
      title: title || (type === "ticket" ? "⚠️ Support ticket" : "📋 Bagong quote request"),
      body: body || "",
      image: image || "",
      tag: `${type || "update"}-${Date.now()}`,
      url: "/",
    });
    const subject = VAPID_SUBJECT || "mailto:dna.rj2.integrations@gmail.com";
    let sent = 0;
    const dead = [];
    await Promise.all(subs.map(async (s) => {
      try {
        const headers = {
          TTL: "86400",
          Urgency: "high",
          Authorization: vapidAuthHeader(s.endpoint, subject, VAPID_PUBLIC_KEY, VAPID_PRIVATE_KEY),
        };
        let res2;
        if (isPing) {
          res2 = await fetch(s.endpoint, { method: "POST", headers });
        } else {
          const enc = encryptPush(s.p256dh, s.auth, payload);
          res2 = await fetch(s.endpoint, {
            method: "POST",
            headers: {
              "Content-Encoding": "aes128gcm",
              "Content-Type": "application/octet-stream",
              ...headers,
            },
            body: enc,
          });
        }
        const pr = res2;
        if (pr.status === 404 || pr.status === 410) dead.push(s.endpoint);
        else if (!pr.ok) throw new Error("push endpoint " + pr.status);
        else sent++;
      } catch (e2) {
        const m = String(e2?.message || "");
        if (/404|410/.test(m)) dead.push(s.endpoint);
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
    console.log(`[push-send] sent: ${sent}, pruned: ${dead.length}`);
    return res.status(200).json({ ok: true, sent, pruned: dead.length });
  } catch (e) {
    return res.status(500).json({ error: String(e?.message || e) });
  }
}
