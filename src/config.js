// Central runtime config. No secrets here — anon/public values only.
const LS_KEY = "stack-config-v1";
const defaults = {
  supabaseUrl: "",
  supabaseAnonKey: "",
  livekitUrl: "",
  livekitTokenEndpoint: "/api/livekit-token",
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
  return { ...defaults, ...(window.__APP_CONFIG || {}), ...stored, ...fromQuery() };
}
export function saveConfig(patch) {
  const cur = loadConfig();
  const next = { ...cur, ...patch };
  try { localStorage.setItem(LS_KEY, JSON.stringify(next)); } catch {}
  return next;
}
