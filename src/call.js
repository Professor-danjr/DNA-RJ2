// Private P2P video calls (Zoom/Meet-style). One room per quote/ticket id,
// e.g. room "dna-Q-ABC123". Developer joins first and waits; the client joins
// from their Track page. Presentation = screen share; the stage switches to
// presenter layout automatically when anyone shares their screen.
import { fetchToken } from "./livekit-client.js";

export async function openCall({ url, endpoint, roomName, title, displayName, recordKind, recordId, myRole, myEmail, sbCfg, preMedia }) {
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
    <button type="button" class="cb-enable" hidden>📷 Tap to enable camera &amp; mic</button>
    <div class="callstage"></div>
    <div class="callpres" hidden>
      <div class="preshead"><b>📊 Presentation</b><span class="prescount"></span><button type="button" class="pres-x" aria-label="Stop presenting">✕</button></div>
      <div class="presslides"></div>
      <div class="presnav"><button type="button" class="pres-prev" aria-label="Previous">‹</button><span class="prespos"></span><button type="button" class="pres-next" aria-label="Next">›</button></div>
      <div class="presstat"></div>
      <input type="file" class="pres-file" hidden multiple accept=".pdf,.xls,.xlsx,image/*,video/*" />
    </div>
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
  const enableBtn = ov.querySelector(".cb-enable");
  head.textContent = (title || roomName) + " · v84";
  const say = (t) => { msg.textContent = t || ""; };

  // ---- presence + invitations (Supabase call_rooms, one row per room) ----
  // Dev sees live "Client online/offline" here and can send a bottom-sheet
  // invite the moment the client comes online. No-ops when Supabase is off.
  const ONLINE_MS = 90000, HEARTBEAT_MS = 30000, POLL_MS = 5000, FAST_POLL_MS = 300;
  // Adaptive presence polling: 300ms while waiting for the other party
  // (near-instant online detection + auto-invite), 5s once they're in call
  // or the tab is hidden (saves data/battery).
  const isDevSide = myRole === "dev";
  const otherName = isDevSide ? "Client" : "Technician";
  const presOn = !!(sbCfg?.supabaseUrl && sbCfg?.supabaseAnonKey && recordId);
  let sbPres = null, lastRow = null, presErr = "", remoteInCall = false, wasOnline = false;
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
      // AUTO-INVITE: the moment the client comes online while the dev waits,
      // the bottom-sheet invitation goes out by itself (manual Invite stays too).
      if (online && !wasOnline && !remoteInCall && inv !== "pending" && !(inv === "accepted" && invFresh)) {
        const nowIso = new Date().toISOString();
        presBeat({ invite: "pending", invite_at: nowIso });
        lastRow = { ...(lastRow || {}), invite: "pending", invite_at: nowIso };
      }
      const inv2 = lastRow?.invite;
      const invFresh2 = lastRow?.invite_at && (Date.now() - new Date(lastRow.invite_at).getTime() < 5 * 60 * 1000);
      if (remoteInCall) { inviteBtn.hidden = true; }
      else if (inv2 === "pending" && invFresh2) { t += " · invitation sent…"; inviteBtn.hidden = true; }
      else if (inv2 === "accepted" && invFresh2) { t += " · accepted — waiting for them to join…"; inviteBtn.hidden = true; }
      else {
        if (inv2 === "declined" && invFresh2) t += " · declined";
        inviteBtn.hidden = !online;
      }
    }
    wasOnline = online;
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

  // ---- file presentation (dev presents, both watch, slides stay in sync) ----
  // Dev taps 🖥 → file picker (PDF / xlsx / photos / videos). Files upload to
  // shared storage; the slide LIST + current index travel over LiveKit data,
  // so dev's ‹ › instantly moves the client's slide too. Client has no
  // controls — watch only. No SQL changes (reuses ticket-photos bucket).
  const presPanel = ov.querySelector(".callpres");
  const presSlidesEl = ov.querySelector(".presslides");
  const presCount = ov.querySelector(".prescount");
  const presPos = ov.querySelector(".prespos");
  const presStat = ov.querySelector(".presstat");
  const presFile = ov.querySelector(".pres-file");
  const presPrev = ov.querySelector(".pres-prev");
  const presNext = ov.querySelector(".pres-next");
  const presX = ov.querySelector(".pres-x");
  const txtEnc = new TextEncoder(), txtDec = new TextDecoder();
  let slides = []; // [{kind:'img'|'video'|'sheet', url?, name, grid?}]
  let presIndex = 0;
  const presSay = (t) => { if (presStat) presStat.textContent = t || ""; };
  if (!isDevSide && presentBtn) presentBtn.hidden = true; // clients watch only

  async function ensureSb() {
    if (!sbPres) {
      const { getSupabase } = await import("./supabase-client.js");
      sbPres = await getSupabase(sbCfg);
    }
    return sbPres;
  }
  async function presUpload(blob, ext, contentType) {
    const sb = await ensureSb();
    const path = `pres/${Date.now()}-${Math.random().toString(36).slice(2, 8)}.${ext}`;
    const { error } = await sb.storage.from("ticket-photos").upload(path, blob, { contentType });
    if (error) throw error;
    const { data } = sb.storage.from("ticket-photos").getPublicUrl(path);
    if (!data?.publicUrl) throw new Error("upload failed");
    return data.publicUrl;
  }
  function publishPres() {
    if (!isDevSide || closed) return;
    try {
      room.localParticipant.publishData(txtEnc.encode(JSON.stringify({ t: "pres", files: slides, index: presIndex })), { reliable: true });
    } catch {}
  }
  function renderPres() {
    if (closed) return;
    if (!slides.length) { presPanel.hidden = true; return; }
    presPanel.hidden = false;
    presIndex = Math.max(0, Math.min(presIndex, slides.length - 1));
    const s = slides[presIndex];
    presCount.textContent = s?.name || "";
    presPos.textContent = `${presIndex + 1} / ${slides.length}`;
    const showNav = isDevSide && slides.length > 1;
    presPrev.hidden = !showNav; presNext.hidden = !showNav;
    presX.hidden = !isDevSide;
    presSlidesEl.innerHTML = "";
    if (!s) return;
    if (s.kind === "video") {
      const v = document.createElement("video");
      v.src = s.url; v.controls = true; v.playsInline = true; v.preload = "metadata";
      presSlidesEl.appendChild(v);
    } else if (s.kind === "sheet") {
      const wrap = document.createElement("div");
      wrap.className = "presSheet";
      const tbl = document.createElement("table");
      for (const row of s.grid) {
        const tr = document.createElement("tr");
        for (const cell of row) { const td = document.createElement("td"); td.textContent = cell; tr.appendChild(td); }
        tbl.appendChild(tr);
      }
      wrap.appendChild(tbl);
      presSlidesEl.appendChild(wrap);
    } else {
      const img = document.createElement("img");
      img.src = s.url; img.alt = s.name || "";
      presSlidesEl.appendChild(img);
    }
  }
  function applyPres(msg) {
    if (!msg || !Array.isArray(msg.files)) return;
    slides = msg.files.filter((f) => f && (f.url || f.grid));
    presIndex = Math.max(0, Math.min(msg.index | 0, slides.length - 1));
    presSay("");
    renderPres();
  }
  async function downscalePhoto(file) {
    const bmp = await createImageBitmap(file);
    const max = 1600, sc = Math.min(1, max / Math.max(bmp.width, bmp.height));
    const c = document.createElement("canvas");
    c.width = Math.max(1, Math.round(bmp.width * sc));
    c.height = Math.max(1, Math.round(bmp.height * sc));
    c.getContext("2d").drawImage(bmp, 0, 0, c.width, c.height);
    try { bmp.close(); } catch {}
    return new Promise((res, rej) => c.toBlob((b) => b ? res(b) : rej(new Error("encode failed")), "image/jpeg", 0.82));
  }
  async function pdfToSlides(file, push) {
    const pdfjs = await import("https://esm.sh/pdfjs-dist@4.2.67");
    pdfjs.GlobalWorkerOptions.workerSrc = "https://esm.sh/pdfjs-dist@4.2.67/build/pdf.worker.min.mjs";
    const pdf = await pdfjs.getDocument({ data: new Uint8Array(await file.arrayBuffer()) }).promise;
    const n = pdf.numPages; // unlimited pages
    for (let p = 1; p <= n; p++) {
      const page = await pdf.getPage(p);
      const vp = page.getViewport({ scale: 1 });
      const sc = Math.min(2, 1200 / vp.width);
      const v2 = page.getViewport({ scale: sc });
      const c = document.createElement("canvas");
      c.width = Math.round(v2.width); c.height = Math.round(v2.height);
      await page.render({ canvasContext: c.getContext("2d"), viewport: v2 }).promise;
      const blob = await new Promise((res, rej) => c.toBlob((b) => b ? res(b) : rej(new Error("encode failed")), "image/jpeg", 0.82));
      const url = await presUpload(blob, "jpg", "image/jpeg");
      push({ kind: "img", url, name: `${file.name} · p.${p}` });
      if (n > 1) presSay(`${file.name}: page ${p}/${n} done…`);
      try { page.cleanup(); } catch {}
    }
    try { await pdf.destroy(); } catch {}
  }
  async function sheetToSlide(file) {
    const XLSX = await import("https://esm.sh/xlsx@0.18.5");
    const wb = XLSX.read(await file.arrayBuffer(), { type: "array" });
    const ws = wb.Sheets[wb.SheetNames[0]];
    const grid = XLSX.utils.sheet_to_json(ws, { header: 1, defval: "" }).slice(0, 40).map((r) => r.slice(0, 10).map((c) => String(c ?? "")));
    if (!grid.length) throw new Error("empty sheet");
    return { kind: "sheet", name: file.name, grid };
  }
  async function handlePresFiles(list) {
    const files = [...list].slice(0, 12);
    if (!files.length) return;
    presSay("Preparing…");
    renderPres();
    let done = 0;
    const push = (s) => { slides.push(s); renderPres(); publishPres(); };
    for (const f of files) {
      try {
        const nm = (f.name || "file").toLowerCase();
        presSay(`Uploading ${++done}/${files.length}: ${f.name}`);
        if (/\.(png|jpe?g|gif|webp|heic|heif|bmp)$/.test(nm) || (f.type || "").startsWith("image/")) {
          const url = await presUpload(await downscalePhoto(f), "jpg", "image/jpeg");
          push({ kind: "img", url, name: f.name });
        } else if (/\.(mp4|mov|webm|3gp|mkv)$/.test(nm) || (f.type || "").startsWith("video/")) {
          if (f.size > 100 * 1024 * 1024) { presSay(`${f.name}: over 100MB, skipped.`); continue; }
          const ext = (nm.split(".").pop() || "mp4").replace(/[^a-z0-9]/g, "") || "mp4";
          const url = await presUpload(f, ext, f.type || "video/mp4");
          push({ kind: "video", url, name: f.name });
        } else if (/\.pdf$/.test(nm) || f.type === "application/pdf") {
          await pdfToSlides(f, push);
        } else if (/\.(xlsx|xls|csv)$/.test(nm)) {
          push(await sheetToSlide(f));
        } else { presSay(`${f.name}: file type not supported (PDF, Excel, photo, video).`); }
      } catch (e) { presSay(`${f.name}: ${e?.message || e}`); }
    }
    if (slides.length) { presSay(""); renderPres(); publishPres(); }
  }
  if (presFile) presFile.onchange = () => { handlePresFiles(presFile.files); presFile.value = ""; };
  // presentBtn (callbar 🖥) is wired in the controls section below.
  if (presPrev) presPrev.onclick = () => { if (presIndex > 0) { presIndex--; renderPres(); publishPres(); } };
  if (presNext) presNext.onclick = () => { if (presIndex < slides.length - 1) { presIndex++; renderPres(); publishPres(); } };
  if (presX) presX.onclick = () => { slides = []; presIndex = 0; renderPres(); publishPres(); presSay(""); };
  // NOTE: the old screen-share toggle lived on presentBtn — replaced by the
  // file picker above (dev opens picker; client button is hidden).
  // (Data-channel pres handler + republish loop are registered in the events
  // section below, after `room` exists.)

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
    if (isDevSide && slides.length) publishPres(); // late joiner catches up instantly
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
  // File-presentation data channel (registered here — after `room` exists).
  room.on(RoomEvent.DataReceived, (payload) => {
    try {
      const m = JSON.parse(txtDec.decode(payload));
      if (m?.t === "pres") applyPres(m);
      else if (m?.t === "pres-req" && isDevSide && slides.length) publishPres();
    } catch {}
  });
  const presRepubT = setInterval(() => { if (isDevSide && slides.length && !closed && !remoteInCall) publishPres(); }, 5000);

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
  presentBtn.onclick = () => { if (isDevSide) presFile?.click(); }; // file presentation (dev only); screen-share removed
  // Camera/mic blocked (denied or dismissed prompt): show a tap-to-retry
  // button — each tap is a fresh user gesture, so the prompt comes back.
  // Without this the call stays in "allow camera/mic, then rejoin" limbo.
  function mediaBlocked(e) {
    const denied = /denied|dismissed|notallowed|notfound|notreadable/i.test(e?.name || e?.message || "");
    say(denied
      ? "Camera/mic is blocked. Tap the button below to allow — if the browser says no, tap the 🔒/ⓘ icon in the address bar → Permissions → allow Camera & Microphone, then tap again."
      : "Camera/mic unavailable (" + (e?.message || e) + "). You can still stay in the call and retry below.");
    if (enableBtn) enableBtn.hidden = false;
  }
  if (enableBtn) enableBtn.onclick = async () => {
    enableBtn.disabled = true; say("");
    try {
      const s = await navigator.mediaDevices.getUserMedia({ audio: true, video: true });
      for (const t of s.getAudioTracks()) await room.localParticipant.publishTrack(t);
      for (const t of s.getVideoTracks()) await room.localParticipant.publishTrack(t, { source: Track.Source.Camera });
      try { await room.localParticipant.setCameraEnabled(true); await room.localParticipant.setMicrophoneEnabled(true); } catch {}
      syncPeer("local", { label: `${displayName || "You"} (you)`, videoTrack: camTrackOf(room.localParticipant), audioMuted: false, isLocal: true });
      micBtn.textContent = "🔊"; micBtn.classList.remove("off");
      camBtn.textContent = "📷"; camBtn.classList.remove("off");
      enableBtn.hidden = true;
    } catch (e) { mediaBlocked(e); }
    enableBtn.disabled = false;
  };
  presentBtn.onclick = () => { if (isDevSide) presFile?.click(); }; // file presentation (dev only); screen-share removed
  function close(why) {
    if (closed) return;
    closed = true;
    try { clearInterval(presBeatT); clearTimeout(presTimer); clearInterval(presRepubT); } catch {}
    try { room.disconnect(); } catch {}
    ov.remove();
    if (why) console.log("[call]", why);
  }
  ov.querySelector(".callx").onclick = () => close();
  ov.querySelector(".cb-leave").onclick = () => close();

  // presence loops (best-effort; silent when Supabase is off)
  presBeat({});
  const presBeatT = presOn ? setInterval(() => presBeat({}), HEARTBEAT_MS) : null;
  let presTimer = null;
  function presPollLoop() {
    if (closed) return;
    try { presPoll(); } catch {}
    if (closed) return;
    const fast = presOn && !remoteInCall && !document.hidden;
    presTimer = setTimeout(presPollLoop, fast ? FAST_POLL_MS : POLL_MS);
  }
  if (presOn) { presEl.hidden = false; ptxt.textContent = `${otherName}…`; presPollLoop(); }

  // ---- connect ----
  // preMedia was grabbed in the tap gesture (openRecordCall) so the permission
  // prompt is allowed. Publish it instead of asking a second time.
  let preStream = null, preMediaErr = null;
  try {
    const token = await fetchToken(endpoint, displayName || ("guest-" + Math.random().toString(36).slice(2, 8)), roomName);
    if (preMedia) { try { preStream = await preMedia; } catch (e) { preStream = null; preMediaErr = e; } }
    await room.connect(url, token);
    if (preStream) {
      try {
        for (const t of preStream.getAudioTracks()) await room.localParticipant.publishTrack(t);
        for (const t of preStream.getVideoTracks()) await room.localParticipant.publishTrack(t, { source: Track.Source.Camera });
      } catch (e) { console.log("[call] publish pre-stream", e); }
    }
    try {
      await room.localParticipant.setCameraEnabled(true);
      await room.localParticipant.setMicrophoneEnabled(true);
    } catch (e) { mediaBlocked(preMediaErr || e); }
    // Ask whoever is presenting for the current slide state (dev auto-replies).
    try { room.localParticipant.publishData(txtEnc.encode(JSON.stringify({ t: "pres-req" })), { reliable: true }); } catch {}
  } catch (e) {
    say("Could not join: " + (e?.message || e));
    try { preStream?.getTracks?.().forEach((t) => { try { t.stop(); } catch {} }); } catch {}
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
