// Web Push subscribe/unsubscribe + fire-and-forget sender trigger.
// No side effects on import — safe to load anywhere (preview-safe).
import { loadConfig } from "./config.js";

const SW_PATH = "src/sw.js";

function urlB64ToU8(s) {
  const b = s.replace(/-/g, "+").replace(/_/g, "/");
  const bin = atob(b + "=".repeat((4 - (b.length % 4)) % 4));
  return Uint8Array.from(bin, (c) => c.charCodeAt(0));
}

export function pushSupported() {
  try {
    return ("serviceWorker" in navigator) && ("PushManager" in window) && ("Notification" in window);
  } catch { return false; }
}

// "unsupported" | "denied" | "subscribed" | "off"
export async function pushStatus() {
  if (!pushSupported()) return "unsupported";
  try {
    if (Notification.permission === "denied") return "denied";
    const reg = await navigator.serviceWorker.getRegistration();
    const sub = await reg?.pushManager.getSubscription();
    return sub ? "subscribed" : "off";
  } catch { return "unsupported"; }
}

export async function pushEnable(onStep) {
  const step = (m) => { try { if (onStep) onStep(m); } catch {} };
  if (!pushSupported()) throw new Error("Hindi supported ng browser na ito ang push notifications.");
  if (!window.isSecureContext && location.hostname !== "localhost")
    throw new Error("Kailangan ng HTTPS (gagana ito sa Vercel site, hindi sa preview).");
  step("Hinihingi ang permission…");
  const perm = await Notification.requestPermission();
  if (perm !== "granted") throw new Error("Kailangang i-allow ang notifications sa browser/phone settings.");
  step("Nire-register ang service worker…");
  const reg = await navigator.serviceWorker.register(SW_PATH);
  try {
    await Promise.race([
      navigator.serviceWorker.ready,
      new Promise((_, rej) => setTimeout(() => rej(new Error("service worker timeout")), 15000)),
    ]);
  } catch {}
  const cfg = loadConfig();
  if (!cfg.vapidPublicKey) throw new Error("Kulang ang VAPID public key sa config.");
  step("Nagsu-subscribe…");
  const sub = await reg.pushManager.subscribe({
    userVisibleOnly: true,
    applicationServerKey: urlB64ToU8(cfg.vapidPublicKey),
  });
  step("Sine-save ang subscription…");
  const j = sub.toJSON();
  const r = await fetch(`${cfg.supabaseUrl}/rest/v1/push_subs`, {
    method: "POST",
    headers: {
      apikey: cfg.supabaseAnonKey,
      Authorization: `Bearer ${cfg.supabaseAnonKey}`,
      "Content-Type": "application/json",
      Prefer: "return=minimal",
    },
    body: JSON.stringify({ endpoint: j.endpoint, p256dh: j.keys.p256dh, auth: j.keys.auth }),
  });
  // 409 = endpoint already saved (re-subscribe) — treat as success.
  if (!r.ok && r.status !== 409) throw new Error(`Hindi na-save ang subscription (${r.status}) — na-run na ba ang push SQL?`);
  return true;
}

export async function pushDisable() {
  try {
    const reg = await navigator.serviceWorker.getRegistration();
    const sub = await reg?.pushManager.getSubscription();
    if (!sub) return true;
    const endpoint = sub.endpoint;
    try { await sub.unsubscribe(); } catch {}
    try {
      const cfg = loadConfig();
      await fetch(`${cfg.supabaseUrl}/rest/v1/push_subs?endpoint=eq.${encodeURIComponent(endpoint)}`, {
        method: "DELETE",
        headers: { apikey: cfg.supabaseAnonKey, Authorization: `Bearer ${cfg.supabaseAnonKey}` },
      });
    } catch {}
    return true;
  } catch (e) { throw e; }
}

// Fire-and-forget: after a quote/ticket is filed, tell /api/push-send to fan
// out a phone-bar notification to subscribed devices. Never throws.
export function notifyPushServer(type, title, body) {
  try {
    fetch("/api/push-send", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ type, title, body }),
    }).catch(() => {});
  } catch {}
}
