// Lazy LiveKit client. Token must come from your server endpoint (never hardcode secrets).
// Tiles: tilesEl is the .videogrid container. Tile 0 = local camera, tile 1+ = remote agents.
export async function joinLiveKit({ url, token, tilesEl }) {
  if (!url) throw new Error("LiveKit URL not configured. Set it in Profile > Backend keys.");
  if (!token) throw new Error("No token (deploy api/livekit-token.js on Vercel first).");
  const livekit = await import("https://esm.sh/livekit-client@2.5.2");
  const { Room, RoomEvent, Track } = livekit;
  const room = new Room();
  const tiles = tilesEl ? [...tilesEl.querySelectorAll(".tile")] : [];
  const labels = tiles.map((t) => t.textContent);

  const ensureTile = (i, label) => {
    if (!tilesEl) return null;
    let t = tiles[i];
    if (!t) {
      t = document.createElement("div");
      t.className = "tile";
      t.textContent = label || "";
      tilesEl.appendChild(t);
      tiles[i] = t;
      labels[i] = label || "";
    }
    return t;
  };
  const showTrack = (i, track, label) => {
    const t = ensureTile(i, label);
    if (!t) return;
    t.classList.toggle("self", i === 0); // mirror only your own camera
    t.textContent = "";
    const el = track.attach();
    t.appendChild(el);
  };
  const clearTile = (i) => {
    const t = tiles[i];
    if (!t) return;
    [...t.querySelectorAll("video, audio")].forEach((el) => {
      try { el.pause(); } catch {}
      el.removeAttribute("src");
      el.load?.();
      el.remove();
    });
    t.textContent = labels[i] || "";
  };
  const attachParticipant = (participant, index) => {
    participant.trackPublications.forEach((pub) => {
      if (pub.isSubscribed && pub.track) {
        if (pub.track.kind === Track.Kind.Video) showTrack(index, pub.track, participant.identity);
        else if (pub.track.kind === Track.Kind.Audio) pub.track.attach();
      }
    });
  };

  room.on(RoomEvent.TrackSubscribed, (track, _pub, participant) => {
    const remotes = [...room.remoteParticipants.values()];
    const idx = 1 + Math.max(0, remotes.indexOf(participant));
    if (track.kind === Track.Kind.Video) showTrack(idx, track, participant.identity);
    else if (track.kind === Track.Kind.Audio) track.attach();
  });
  room.on(RoomEvent.TrackUnsubscribed, (_track, _pub, participant) => {
    const remotes = [...room.remoteParticipants.values()];
    const idx = 1 + Math.max(0, remotes.indexOf(participant));
    const stillHasVideo = [...participant.trackPublications.values()].some(
      (p) => p.isSubscribed && p.track?.kind === Track.Kind.Video
    );
    if (!stillHasVideo) clearTile(idx);
  });
  room.on(RoomEvent.ParticipantDisconnected, () => {
    // rebuild remote tiles: keep tile 0 (local), drop the rest to placeholders
    for (let i = 1; i < tiles.length; i++) clearTile(i);
    const remotes = [...room.remoteParticipants.values()];
    remotes.forEach((p, k) => attachParticipant(p, 1 + k));
  });

  await room.connect(url, token);
  try {
    await room.localParticipant.setCameraEnabled(true);
    await room.localParticipant.setMicrophoneEnabled(true);
  } catch (e) {
    throw new Error("Camera/mic blocked: allow permission, then Join again. (" + (e?.message || e) + ")");
  }
  const camPub = [...room.localParticipant.videoTrackPublications.values()][0];
  if (camPub?.videoTrack) showTrack(0, camPub.videoTrack, "You");
  [...room.remoteParticipants.values()].forEach((p, k) => attachParticipant(p, 1 + k));

  const leave = () => {
    try { room.disconnect(); } catch {}
    tiles.forEach((_, i) => clearTile(i));
  };
  return { room, leave };
}

export async function fetchToken(endpoint, identity, roomName) {
  const r = await fetch(endpoint, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ identity, room: roomName }),
  });
  if (!r.ok) throw new Error("token endpoint " + r.status + " — is /api/livekit-token deployed with env vars?");
  const j = await r.json();
  if (!j.token) throw new Error("token endpoint returned no token");
  return j.token;
}
