// Private P2P video calls (Zoom/Meet-style). One room per quote/ticket id,
// e.g. room "dna-Q-ABC123". Developer joins first and waits; the client joins
// from their Track page. Presentation = screen share; the stage switches to
// presenter layout automatically when anyone shares their screen.
import { fetchToken } from "./livekit-client.js";

export async function openCall({ url, endpoint, roomName, title, displayName, recordKind, recordId, myRole, myEmail, sbCfg }) {
  if (!url) throw new Error("LiveKit URL not configured.");
  const livekit = await import("https://esm.sh/livekit-client@2.5.2");
  const { Room, RoomEvent, Track } = livekit;

  // ---- overlay DOM ----
  const ov = document.createElement("div");
  ov.className = "callov";
  ov.innerHTML = `
    <div class="callhead"><b></b><span class="callcount"></span><button type="button" class="callx" aria-label="Leave">✕</button></div>
    <div class="callpresence" hidden><span class="pdot"></span><span class="ptxt"></span><button type="button" class="cb-invite" hidden>📨 Invite</button></div>
    <div class="callwait" hidden><span class="pulse"></span><span class="callwaittxt">Waiting for the other party to join…</span></div>
    <div class="callstage"></div>
    <div class="callbar">
      <button type="button" class="cb-mic" aria-label="Mute or unmute">🔊</button>
      <button type="button" class="cb-cam" aria-label="Camera on or off">📷</button>
      <button type="button" class="cb-present" aria-label="Present screen">🖥</button>
      <button type="button" class="cb-leave">Leave</button>
    </div>
    <div class="callmsg"></div>`;
  document.body.appendChild(ov);
  const head = ov.querySelector(".callhead b");
  const count = ov.querySelector(".callcount");
  const wait = ov.querySelector(".callwait");
  const stage = ov.querySelector(".callstage");
  const msg = ov.querySelector(".callmsg");
  const micBtn = ov.querySelector(".cb-mic");
  const camBtn = ov.querySelector(".cb-cam");
  const presentBtn = ov.querySelector(".cb-present");
  const presEl = ov.querySelector(".callpresence");
  const pdot = ov.querySelector(".pdot");
  const ptxt = ov.querySelector(".ptxt");
  const inviteBtn = ov.querySelector(".cb-invite");
  head.textContent = title || roomName;
  const say = (t) => { msg.textContent = t || ""; };

  // ---- presence + invitations (Supabase call_rooms, one row per room) ----
  // Dev sees live "Client online/offline" here and can send a bottom-sheet
  // invite the moment the client comes online. No-ops when Supabase is off.
  const ONLINE_MS = 90000, HEARTBEAT_MS = 30000, POLL_MS = 8000;
  const isDevSide = myRole === "dev";
  const otherName = isDevSide ? "Client" : "Technician";
  const presOn = !!(sbCfg?.supabaseUrl && sbCfg?.supabaseAnonKey && recordId);
  let sbPres = null, lastRow = null, presErr = "", remoteInCall = false;
  const ago = (iso) => {
    const s = Math.max(0, Math.round((Date.now() - new Date(iso).getTime()) / 1000));
    if (s < 60) return s + "s ago";
    const m = Math.round(s / 60);
    return m < 60 ? m + "m ago" : Math.round(m / 60) + "h ago";
  };
  async function presBeat(patch) {
    if (!presOn) return;
    try {
      if (!sbPres) {
        const { getSupabase } = await import("./supabase-client.js");
        sbPres = await getSupabase(sbCfg);
      }
      const row = { room: roomName, record_kind: recordKind || null, record_id: recordId || null, updated_at: new Date().toISOString(), ...patch };
      if (isDevSide) row.dev_seen = new Date().toISOString();
      else { row.client_seen = new Date().toISOString(); if (myEmail) row.client_email = myEmail; }
      await sbPres.from("call_rooms").upsert(row, { onConflict: "room" });
    } catch {}
  }
  function paintPresence() {
    if (!presOn || closed) return;
    presEl.hidden = false;
    if (presErr === "setup") {
      pdot.className = "pdot";
      ptxt.textContent = "⚠ presence unavailable — re-run the setup SQL in Supabase";
      inviteBtn.hidden = true;
      return;
    }
    const otherSeen = isDevSide ? lastRow?.client_seen : lastRow?.dev_seen;
    const online = !!otherSeen && (Date.now() - new Date(otherSeen).getTime() < ONLINE_MS);
    presEl.hidden = false;
    pdot.className = "pdot" + (online ? " on" : "");
    let t = online ? `${otherName} online` : otherSeen ? `${otherName} offline · last seen ${ago(otherSeen)}` : (isDevSide ? "Waiting for client to open the app…" : `${otherName} offline`);
    const inv = lastRow?.invite;
    const invFresh = lastRow?.invite_at && (Date.now() - new Date(lastRow.invite_at).getTime() < 5 * 60 * 1000);
    if (isDevSide) {
      if (remoteInCall) { inviteBtn.hidden = true; }
      else if (inv === "pending" && invFresh) { t += " · invitation sent…"; inviteBtn.hidden = true; }
      else if (inv === "accepted" && invFresh) { t += " · accepted — waiting for them to join…"; inviteBtn.hidden = true; }
      else {
        if (inv === "declined" && invFresh) t += " · declined";
        inviteBtn.hidden = !online;
      }
    }
    ptxt.textContent = t;
  }
  async function presPoll() {
    if (!presOn || closed) return;
    try {
      if (!sbPres) {
        const { getSupabase } = await import("./supabase-client.js");
        sbPres = await getSupabase(sbCfg);
      }
      const { data, error } = await sbPres.from("call_rooms").select("client_email,client_seen,dev_seen,invite,invite_at").eq("room", roomName).single();
      if (error) {
        if (error.code === "PGRST116") { lastRow = null; presErr = ""; } // no row yet — normal, keep waiting
        else throw error;
      } else { lastRow = data || null; presErr = ""; }
    } catch (e) {
      lastRow = null;
      presErr = /call_rooms|relation|does not exist|PGRST|policy|permission/i.test(e?.message || "") ? "setup" : "net";
    }
    paintPresence();
  }
  if (inviteBtn) inviteBtn.onclick = async () => {
    inviteBtn.disabled = true;
    await presBeat({ invite: "pending", invite_at: new Date().toISOString() });
    lastRow = { ...(lastRow || {}), invite: "pending", invite_at: new Date().toISOString() };
    paintPresence();
    inviteBtn.disabled = false;
  };

  const room = new Room();
  const tiles = new Map(); // key -> {div, videoSid}
  const peers = new Map(); // key -> {label, sid, videoTrack, screenTrack, audioMuted, videoMuted, isLocal}
  let screen = null; // {track, label}
  let closed = false;

  const peerLabel = (key, p) => (key === "local" ? `${displayName || "You"} (you)` : (p?.identity || p?.name || "Guest"));

  const ensureTile = (key, cls) => {
    let rec = tiles.get(key);
    if (!rec) {
      const div = document.createElement("div");
      div.className = cls + " callpeer";
      div.dataset.key = key;
      stage.appendChild(div);
      rec = { div, videoSid: "" };
      tiles.set(key, rec);
    }
    return rec;
  };
  const dropTile = (key) => {
    const rec = tiles.get(key);
    if (rec) { rec.div.remove(); tiles.delete(key); }
  };
  const setVideo = (rec, track, mirror) => {
    if (!track) {
      if (rec.videoSid) { rec.div.querySelectorAll("video").forEach((v) => v.remove()); rec.videoSid = ""; }
      return;
    }
    if (rec.videoSid === track.sid) return; // already showing this track
    rec.div.querySelectorAll("video").forEach((v) => v.remove());
    const el = track.attach();
    rec.div.appendChild(el);
    rec.div.classList.toggle("mirror", !!mirror);
    rec.videoSid = track.sid;
  };

  function render() {
    if (closed) return;
    // screen stage
    if (screen?.track) {
      const rec = ensureTile("screen", "screenview");
      setVideo(rec, screen.track, false);
      rec.div.querySelector(".pname")?.remove();
      if (!rec.div.querySelector(".pname")) {
        const nm = document.createElement("span");
        nm.className = "pname";
        nm.textContent = screen.label;
        rec.div.appendChild(nm);
      } else rec.div.querySelector(".pname").textContent = screen.label;
    } else dropTile("screen");
    // peer tiles
    for (const [key, p] of peers) {
      const rec = ensureTile(key, "peer");
      setVideo(rec, p.videoTrack, p.isLocal);
      let nm = rec.div.querySelector(".pname");
      if (!nm) { nm = document.createElement("span"); nm.className = "pname"; rec.div.appendChild(nm); }
      nm.textContent = p.label;
      let badge = rec.div.querySelector(".pmute");
      if (p.audioMuted) {
        if (!badge) { badge = document.createElement("span"); badge.className = "pmute"; rec.div.appendChild(badge); }
        badge.textContent = "🔇";
      } else badge?.remove();
      if (!p.videoTrack) {
        rec.div.classList.add("novideo");
        if (!rec.div.querySelector(".avatar")) {
          const av = document.createElement("span");
          av.className = "avatar";
          av.textContent = (p.label || "?").trim().charAt(0).toUpperCase() || "?";
          rec.div.appendChild(av);
        }
      } else {
        rec.div.classList.remove("novideo");
        rec.div.querySelector(".avatar")?.remove();
      }
    }
    for (const key of [...tiles.keys()]) {
      if (key !== "screen" && !peers.has(key)) dropTile(key);
    }
    // layout + waiting state
    const nTiles = tiles.size;
    stage.classList.toggle("solo", nTiles <= 1);
    stage.classList.toggle("present", !!screen?.track);
    const nPeople = peers.size;
    count.textContent = nPeople <= 1 ? "1 in call" : `${nPeople} in call`;
    const remoteCount = [...peers.keys()].filter((k) => k !== "local").length;
    wait.hidden = remoteCount > 0;
    const wasRemote = remoteInCall;
    remoteInCall = remoteCount > 0;
    if (presOn && wasRemote !== remoteInCall) paintPresence();
  }

  const syncPeer = (key, patch) => {
    const p = peers.get(key) || { label: key, videoTrack: null, audioMuted: false, videoMuted: false, isLocal: key === "local" };
    Object.assign(p, patch);
    peers.set(key, p);
    render();
  };
  const camTrackOf = (participant) => {
    const pub = [...participant.videoTrackPublications.values()].find((x) => x.source === Track.Source.Camera && x.videoTrack)
      || [...participant.videoTrackPublications.values()].find((x) => x.videoTrack);
    return pub?.videoTrack || null;
  };

  // ---- events ----
  room.on(RoomEvent.TrackSubscribed, (track, pub, participant) => {
    const key = participant.sid;
    if (track.kind === Track.Kind.Video && (pub?.source === Track.Source.ScreenShare || track.source === Track.Source.ScreenShare)) {
      screen = { track, label: `${peerLabel(key, participant)} is presenting` };
    } else if (track.kind === Track.Kind.Video) {
      syncPeer(key, { label: peerLabel(key, participant), videoTrack: track, videoMuted: false, sid: participant.sid });
    } else if (track.kind === Track.Kind.Audio) {
      try { track.attach(); } catch {}
    }
    render();
  });
  room.on(RoomEvent.TrackUnsubscribed, (track) => {
    if (screen?.track?.sid === track.sid) screen = null;
    for (const [key, p] of peers) if (p.videoTrack?.sid === track.sid) syncPeer(key, { videoTrack: null });
    render();
  });
  room.on(RoomEvent.LocalTrackPublished, (pub) => {
    if (pub.source === Track.Source.ScreenShare && pub.videoTrack) {
      screen = { track: pub.videoTrack, label: "You are presenting" };
      presentBtn.classList.add("on");
      presentBtn.textContent = "⏹";
      render();
    }
  });
  room.on(RoomEvent.LocalTrackUnpublished, (pub) => {
    if (pub.source === Track.Source.ScreenShare) {
      screen = null;
      presentBtn.classList.remove("on");
      presentBtn.textContent = "🖥";
      render();
    }
  });
  room.on(RoomEvent.ParticipantConnected, (p) => {
    syncPeer(p.sid, { label: peerLabel(p.sid, p), sid: p.sid });
    [...p.trackPublications.values()].forEach((pub) => {
      if (!pub.isSubscribed || !pub.track) return;
      if (pub.track.kind === Track.Kind.Video) {
        if (pub.source === Track.Source.ScreenShare) screen = { track: pub.track, label: `${peerLabel(p.sid, p)} is presenting` };
        else syncPeer(p.sid, { videoTrack: pub.track });
      } else if (pub.track.kind === Track.Kind.Audio) { try { pub.track.attach(); } catch {} }
    });
    render();
  });
  room.on(RoomEvent.ParticipantDisconnected, (p) => {
    peers.delete(p.sid);
    render();
  });
  room.on(RoomEvent.TrackMuted, (pub, participant) => {
    const key = participant.isLocal ? "local" : participant.sid;
    if (pub.kind === Track.Kind.Audio) syncPeer(key, { audioMuted: true });
    if (pub.kind === Track.Kind.Video && pub.source !== Track.Source.ScreenShare) syncPeer(key, { videoMuted: true, videoTrack: null });
  });
  room.on(RoomEvent.TrackUnmuted, (pub, participant) => {
    const key = participant.isLocal ? "local" : participant.sid;
    if (pub.kind === Track.Kind.Audio) syncPeer(key, { audioMuted: false });
    if (pub.kind === Track.Kind.Video && pub.source !== Track.Source.ScreenShare && pub.videoTrack) {
      syncPeer(key, { videoMuted: false, videoTrack: pub.videoTrack });
    }
  });
  room.on(RoomEvent.Disconnected, () => { if (!closed) close("Call ended."); });

  // ---- controls ----
  micBtn.onclick = async () => {
    try {
      const p = room.localParticipant;
      const on = !p.isMicrophoneEnabled;
      await p.setMicrophoneEnabled(on);
      micBtn.textContent = on ? "🔊" : "🔇";
      micBtn.classList.toggle("off", !on);
      syncPeer("local", { audioMuted: !on });
    } catch (e) { say("Mic: " + (e?.message || e)); }
  };
  camBtn.onclick = async () => {
    try {
      const p = room.localParticipant;
      const on = !p.isCameraEnabled;
      await p.setCameraEnabled(on);
      camBtn.textContent = on ? "📷" : "🚫";
      camBtn.classList.toggle("off", !on);
      if (!on) syncPeer("local", { videoTrack: null, videoMuted: true });
      else syncPeer("local", { videoTrack: camTrackOf(p), videoMuted: false });
    } catch (e) { say("Camera: " + (e?.message || e)); }
  };
  presentBtn.onclick = async () => {
    try {
      const pub = room.localParticipant.getTrackPublication?.(Track.Source.ScreenShare);
      if (pub) await room.localParticipant.setScreenShareEnabled(false);
      else await room.localParticipant.setScreenShareEnabled(true);
    } catch (e) { say("Present: screen share was blocked or cancelled."); }
  };
  function close(why) {
    if (closed) return;
    closed = true;
    try { clearInterval(presBeatT); clearInterval(presPollT); } catch {}
    try { room.disconnect(); } catch {}
    ov.remove();
    if (why) console.log("[call]", why);
  }
  ov.querySelector(".callx").onclick = () => close();
  ov.querySelector(".cb-leave").onclick = () => close();

  // presence loops (best-effort; silent when Supabase is off)
  presBeat({});
  const presBeatT = presOn ? setInterval(() => presBeat({}), HEARTBEAT_MS) : null;
  const presPollT = presOn ? setInterval(presPoll, POLL_MS) : null;
  if (presOn) { presEl.hidden = false; ptxt.textContent = `${otherName}…`; presPoll(); }

  // ---- connect ----
  try {
    const token = await fetchToken(endpoint, displayName || ("guest-" + Math.random().toString(36).slice(2, 8)), roomName);
    await room.connect(url, token);
    try {
      await room.localParticipant.setCameraEnabled(true);
      await room.localParticipant.setMicrophoneEnabled(true);
    } catch (e) {
      say("Allow camera/mic, then rejoin. (" + (e?.message || e) + ")");
    }
  } catch (e) {
    say("Could not join: " + (e?.message || e));
    micBtn.disabled = true; camBtn.disabled = true; presentBtn.disabled = true;
    return { room, close, failed: true };
  }
  syncPeer("local", {
    label: `${displayName || "You"} (you)`,
    videoTrack: camTrackOf(room.localParticipant),
    audioMuted: !room.localParticipant.isMicrophoneEnabled,
    isLocal: true,
  });
  [...room.remoteParticipants.values()].forEach((p) => {
    syncPeer(p.sid, { label: peerLabel(p.sid, p), sid: p.sid });
    [...p.trackPublications.values()].forEach((pub) => {
      if (!pub.isSubscribed || !pub.track) return;
      if (pub.track.kind === Track.Kind.Video) {
        if (pub.source === Track.Source.ScreenShare) screen = { track: pub.track, label: `${peerLabel(p.sid, p)} is presenting` };
        else syncPeer(p.sid, { videoTrack: pub.track });
      } else if (pub.track.kind === Track.Kind.Audio) { try { pub.track.attach(); } catch {} }
    });
  });
  render();
  return { room, close };
}
