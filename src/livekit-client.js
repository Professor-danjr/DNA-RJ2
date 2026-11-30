// Lazy LiveKit client. Token must come from your server endpoint (never hardcode secrets).
export async function joinLiveKit({ url, token }) {
  if (!url) throw new Error("LiveKit URL not configured.");
  if (!token) throw new Error("No token (deploy api/livekit-token.js on Vercel first).");
  const livekit = await import("https://esm.sh/livekit-client@2.5.2");
  const room = new livekit.Room();
  await room.connect(url, token);
  return { room, leave: () => room.disconnect() };
}
export async function fetchToken(endpoint, identity, roomName) {
  const r = await fetch(endpoint, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ identity, room: roomName }),
  });
  if (!r.ok) throw new Error("token endpoint " + r.status);
  const j = await r.json();
  if (!j.token) throw new Error("token endpoint returned no token");
  return j.token;
}
