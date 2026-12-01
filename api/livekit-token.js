// Vercel serverless function: mints LiveKit access tokens.
// Env vars (Vercel dashboard > Settings > Environment Variables — never commit these):
//   LIVEKIT_API_KEY, LIVEKIT_API_SECRET, LIVEKIT_URL (e.g. wss://your-room.livekit.cloud)
import { AccessToken } from "livekit-server-sdk";
export default async function handler(req, res) {
  try {
    if (req.method !== "POST") return res.status(405).json({ error: "POST only" });
    const { identity, room } = req.body || {};
    if (!identity || !room) return res.status(400).json({ error: "identity + room required" });
    const at = new AccessToken(process.env.LIVEKIT_API_KEY, process.env.LIVEKIT_API_SECRET, { identity });
    at.addGrant({ roomJoin: true, room, canPublish: true, canSubscribe: true });
    const token = await at.toJwt();
    return res.status(200).json({ token, url: process.env.LIVEKIT_URL });
  } catch (e) {
    return res.status(500).json({ error: String(e?.message || e) });
  }
}
