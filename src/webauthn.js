// WebAuthn passkeys. Stores credential IDs locally; mirror to Supabase when available.
const LS_KEY = "webauthn-creds-v1";
function b64urlToU8(s) {
  s = s.replace(/-/g, "+").replace(/_/g, "/");
  const pad = s.length % 4 ? "=".repeat(4 - (s.length % 4)) : "";
  const bin = atob(s + pad);
  return Uint8Array.from(bin, (c) => c.charCodeAt(0));
}
function u8ToB64url(u8) {
  let bin = "";
  for (const b of u8) bin += String.fromCharCode(b);
  return btoa(bin).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}
export function listLocalCreds() {
  try { return JSON.parse(localStorage.getItem(LS_KEY) || "[]"); } catch { return []; }
}
function saveLocalCred(id) {
  const cur = listLocalCreds();
  if (!cur.includes(id)) cur.push(id);
  try { localStorage.setItem(LS_KEY, JSON.stringify(cur)); } catch {}
}
export async function registerPasskey(username) {
  if (!window.PublicKeyCredential) throw new Error("WebAuthn not supported in this browser.");
  const challenge = crypto.getRandomValues(new Uint8Array(32));
  const cred = await navigator.credentials.create({
    publicKey: {
      challenge,
      rp: { name: location.hostname || "app" },
      user: { id: crypto.getRandomValues(new Uint8Array(16)), name: username || "user", displayName: username || "user" },
      pubKeyCredParams: [{ alg: -7, type: "public-key" }, { alg: -257, type: "public-key" }],
      authenticatorSelection: { userVerification: "preferred" },
      timeout: 60000,
    },
  });
  const id = u8ToB64url(new Uint8Array(cred.rawId));
  saveLocalCred(id);
  return id;
}
export async function loginPasskey() {
  if (!window.PublicKeyCredential) throw new Error("WebAuthn not supported in this browser.");
  const allow = listLocalCreds().map((id) => ({ type: "public-key", id: b64urlToU8(id) }));
  const challenge = crypto.getRandomValues(new Uint8Array(32));
  const opts = { publicKey: { challenge, timeout: 60000, userVerification: "preferred" } };
  if (allow.length) opts.publicKey.allowCredentials = allow;
  const assertion = await navigator.credentials.get(opts);
  return u8ToB64url(new Uint8Array(assertion.rawId));
}
