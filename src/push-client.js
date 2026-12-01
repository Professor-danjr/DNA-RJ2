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

// The SW lives at src/sw.js (scope /src/) while pages live at /,
// so no-arg getRegistration() can't see it — find it explicitly.
async function findPushReg() {
  try {
    const regs = await navigator.serviceWorker.getRegistrations();
    const hit = regs.find((r) =>
      [r.active, r.installing, r.waiting].some((w) => {
        try { return (w?.scriptURL || "").includes("sw.js"); } catch { return false; }
      }) || String(r.scope || "").includes("/src/"));
    if (hit) return hit;
  } catch {}
  try { return await navigator.serviceWorker.getRegistration("src/sw.js"); } catch { return undefined; }
}

// "unsupported" | "denied" | "subscribed" | "off"
export async function pushStatus() {
  if (!pushSupported()) return "unsupported";
  try {
    if (Notification.permission === "denied") return "denied";
    const reg = await findPushReg();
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
    const reg = await findPushReg();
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

export async function pushLocalTest() {
  const reg = await findPushReg();
  if (!reg) throw new Error("Walang service worker — i-tap muna ang Enable push notifications.");
  await reg.showNotification("🔔 DNA-RJ2 test", {
    body: "Kung nakita mo ito sa notification bar, gumagana ang display ng phone mo.",
    icon: "./images/logo.png",
    badge: "./images/logo.png",
    tag: "dna-test",
  });
}

// Local-only image test: bypasses push/crypto/server — tests ONLY whether this
// phone can render notification pictures at all (uses a bundled site image).
export async function pushLocalImageTest() {
  const reg = await findPushReg();
  if (!reg) throw new Error("Walang service worker — i-tap muna ang Enable push notifications.");
  await reg.showNotification("⚠️ Support ticket (img test)", {
    body: "Kung may malaking picture sa ilalim nito, kaya ng phone mo ang image notifications — i-expand kung collapsed.",
    icon: "./images/logo.png",
    badge: "./images/logo.png",
    image: new URL("src/images/brands/dyness.jpg", location.href).href,
    tag: "dna-img-test",
  });
}

// Which service worker is actually active: "sw7-img" | "none" | "old (…)".
// Proves whether the phone already runs the new worker or the old one.
export async function getActiveSwVersion() {
  try {
    const reg = await findPushReg();
    const sw = reg?.active;
    if (!sw) return "none";
    return await new Promise((resolve) => {
      let done = false;
      const to = setTimeout(() => { if (!done) { done = true; resolve("old (no reply — lumang SW pa ang aktibo)"); } }, 3000);
      const ch = new MessageChannel();
      ch.port1.onmessage = (e) => { if (!done) { done = true; clearTimeout(to); resolve(e.data?.swVersion || "old"); } };
      try { sw.postMessage({ type: "get-version" }, [ch.port2]); }
      catch { if (!done) { done = true; clearTimeout(to); resolve("old"); } }
    });
  } catch { return "?"; }
}
// Force the browser to fetch the newest src/sw.js and activate it.
// Needed because our worker lives under /src/ scope while the page is at /,
// so automatic update checks rarely trigger. Subscription survives (same scope).
export async function updateSw() {
  try {
    const reg = await findPushReg();
    if (!reg) return "none";
    try { await reg.update(); } catch {}
    for (let i = 0; i < 10; i++) {
      await new Promise((r) => setTimeout(r, 500));
      const v = await getActiveSwVersion();
      if (v !== "none" && v !== "?" && !/^old/i.test(v)) return v;
    }
    return await getActiveSwVersion();
  } catch { return "?"; }
}
export async function pushServerTest() {
  const r = await fetch("/api/push-send", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ type: "ping", title: "ping", body: "server test" }),
    keepalive: true,
  });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(j.error || ("server " + r.status));
  return j; // {ok, sent, pruned}
}
// Fire-and-forget: after a quote/ticket is filed, tell /api/push-send to fan
// out a phone-bar notification to subscribed devices. Never throws.
// `image` = optional https URL (e.g. client's uploaded photo) shown big
// in the notification; ignored when empty/non-remote.
export function notifyPushServer(type, title, body, image) {
  try {
    fetch("/api/push-send", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ type, title, body, image: image || "" }),
      keepalive: true,
    }).catch(() => {});
  } catch {}
}
