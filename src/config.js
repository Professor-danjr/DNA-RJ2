// Central runtime config. No secrets here — anon/public values only.
const LS_KEY = "stack-config-v1";
const defaults = {
  supabaseUrl: "https://auozcwqlhairyzvyrxrv.supabase.co",
  supabaseAnonKey: "sb_publishable_97UxEJeOXsW3vsB6GtmQhg_bFqt5U91",
  livekitUrl: "wss://dna-rj2-av8qd6pq.livekit.cloud",
  livekitTokenEndpoint: "/api/livekit-token",
  vapidPublicKey: "BPYuLUP5EOigbA0JEYI_yplNQq_a4iW-FsXCTLapTmKhz9T1Y31oELIIXzu127mxmwA0UTQnSxqEbSQkKHcSSmc",
};
function fromQuery() {
  const q = new URLSearchParams(location.search);
  const o = {};
  for (const k of Object.keys(defaults)) if (q.get(k)) o[k] = q.get(k);
  return o;
}
export function loadConfig() {
  let stored = {};
  try { stored = JSON.parse(localStorage.getItem(LS_KEY) || "{}"); } catch {}
  if (!stored.livekitUrl) delete stored.livekitUrl; // let the baked-in default win on devices saved before it existed
  if (!stored.supabaseUrl) delete stored.supabaseUrl;
  if (!stored.supabaseAnonKey) delete stored.supabaseAnonKey;
  return { ...defaults, ...(window.__APP_CONFIG || {}), ...stored, ...fromQuery() };
}
export function saveConfig(patch) {
  const cur = loadConfig();
  const next = { ...cur, ...patch };
  try { localStorage.setItem(LS_KEY, JSON.stringify(next)); } catch {}
  return next;
}
