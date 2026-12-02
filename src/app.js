import { loadConfig, saveConfig } from "./config.js";
import { testSupabase } from "./supabase-client.js";
import { openCall } from "./call.js";
import { registerPasskey, loginPasskey, listLocalCreds } from "./webauthn.js";
import { company } from "./company.js";
import { saveQuote, saveTicket, listMine, clearDevice, deviceRecords, adoptDeviceRows } from "./db.js";
import { notifyPushServer } from "./push-client.js";

const $ = (id) => document.getElementById(id);
const log = (...a) => {
  const el = $("logEl");
  if (!el) return;
  el.textContent += a.map((x) => (typeof x === "string" ? x : JSON.stringify(x))).join(" ") + "\n";
};
const on = (id, fn) => { const el = $(id); if (el) el.addEventListener("click", fn); };
const gotoTab = (pageId) => {
  const btn = document.querySelector(`#tabBarEl .tab[data-page="${pageId}"]`);
  if (btn) btn.click();
};

let cfg = loadConfig();
let myEmail = null; // signed-in account email (set by refreshAuth)
let lastMine = { quotes: [], tickets: [] }; // latest listMine snapshot (for owned-record presence)
const APP_VERSION = "v105";

// Developer accounts: these emails see the Process section on any device.
// (?admin=1 in the URL or 5 taps on the avatar also unlocks it on one device.)
const DEVELOPER_EMAILS = ["danilojresportuno@gmail.com"];
function isDeveloper(user) {
  if (adminUnlocked || isAdminQuery()) return true;
  const em = (user?.email || "").toLowerCase();
  return !!em && DEVELOPER_EMAILS.map((e) => e.toLowerCase()).includes(em);
}

// Admin-only areas (Backend + System log + Clear) stay hidden from clients.
// Reveal via ?admin=1 in the URL or tapping the avatar 5 times.
let adminUnlocked = false;
function isAdminQuery() {
  try { return new URLSearchParams(location.search).has("admin"); } catch { return false; }
}
function applyAdmin() {
  const show = adminUnlocked || isAdminQuery();
  const bg = document.getElementById("backendGroupEl"); if (bg) bg.hidden = !show;
  const lg = document.getElementById("adminLogGroupEl"); if (lg) lg.hidden = !show;
  const cc = document.getElementById("trackClearBtn"); if (cc) cc.hidden = !show;
  const ts = document.getElementById("techStackGroupEl"); if (ts) ts.hidden = !show;
}

function paint() {
  if ($("supabaseUrlInput")) $("supabaseUrlInput").value = cfg.supabaseUrl || "";
  if ($("supabaseKeyInput")) $("supabaseKeyInput").value = cfg.supabaseAnonKey || "";
  if ($("livekitUrlInput")) $("livekitUrlInput").value = cfg.livekitUrl || "";
  if ($("tokenEndpointInput")) $("tokenEndpointInput").value = cfg.livekitTokenEndpoint || "";
  if ($("supabasePill")) $("supabasePill").textContent = cfg.supabaseUrl ? "Supabase: set" : "Supabase: not set";
  if ($("livekitPill")) $("livekitPill").textContent = cfg.livekitUrl ? "LiveKit: set" : "LiveKit: not set";
  if ($("authnPill")) $("authnPill").textContent = "Passkeys: " + listLocalCreds().length + " on this device";
}

function paintCompany() {
  if ($("companyNameEl")) $("companyNameEl").textContent = company.name;
  if ($("companyTaglineEl")) $("companyTaglineEl").textContent = company.tagline;
  if ($("companyContactEl")) $("companyContactEl").textContent = [company.phone, company.mobile, company.email, company.address, company.hours].filter(Boolean).join(" — ");
  const stats = $("statsEl");
  if (stats) stats.innerHTML = company.stats.map((s) => `<div class="stat"><b>${s.value}</b><span>${s.label}</span></div>`).join("");
  const svc = $("servicesEl");
  if (svc) svc.innerHTML = company.services.map((s, i) => `<div class="svc${i === 1 ? " hot" : ""}"><span class="svcnum">0${i + 1}</span><b>${s.title}</b><span>${s.sub}</span><span class="svcplus">+</span></div>`).join("");
  // Brand marquee: one set of logos, duplicated; JS scrolls it pixel by pixel and
  // wraps by exactly one set width, so the loop is seamless with no jump back.
  const mt = $("marqTrackEl");
  if (mt && company.brands) {
    const set = company.brands.map((b) => `<img src="${b.img}" alt="${b.alt}" fetchpriority="high" />`).join("");
    mt.innerHTML = set + set;
    initMarquee(mt);
  }
}

function tickClock() {
  const el = $("clockEl");
  if (!el) return;
  const d = new Date();
  el.textContent = d.getHours() + ":" + String(d.getMinutes()).padStart(2, "0");
}

// Scroll autoplay: every project video plays when scrolled into view (and its
// slide is the active one), pauses when scrolled past or swiped away, and
// plays again when scrolled/swiped back. Falls back to muted play when the
// browser blocks autoplay with sound (user can unmute via controls).
function initScrollAutoplay() {
  if (!("IntersectionObserver" in window)) return;
  const vids = [...document.querySelectorAll("video.projvid")];
  if (!vids.length) return;
  const isActiveSlide = (v) => {
    const slides = v.closest(".slides");
    if (!slides) return true;
    return slides.children[Number(slides.dataset.active || 0)]?.contains(v);
  };
  const tryPlay = (v) => {
    if (!isActiveSlide(v)) return;
    if (v.ended) { try { v.currentTime = 0; } catch {} }
    v.play().catch(() => { v.muted = true; v.play().catch(() => {}); });
  };
  const io = new IntersectionObserver((entries) => {
    for (const en of entries) {
      const v = en.target;
      if (en.isIntersecting && en.intersectionRatio >= 0.25) tryPlay(v);
      else if (!v.paused) v.pause();
    }
  }, { threshold: [0, 0.25] });
  vids.forEach((v) => { v.loop = false; io.observe(v); });
  // When the user swipes a video slider: pause the slides left behind and
  // play the newly active one if it is on screen.
  document.querySelectorAll(".slides").forEach((sl) => {
    sl.addEventListener("slidechange", () => {
      sl.querySelectorAll("video.projvid").forEach((v) => {
        if (isActiveSlide(v)) {
          const r = v.getBoundingClientRect();
          if (r.top < innerHeight && r.bottom > 0 && r.width > 0) tryPlay(v);
        } else if (!v.paused) v.pause();
      });
    });
  });
}

// Pixel-exact marquee: starts only after logos load, moves one direction, and
// wraps by exactly one set width — so it never jumps back to the start.
function initMarquee(track) {
  if (!track || !("requestAnimationFrame" in window)) return;
  try {
    if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) return;
  } catch {}
  const imgs = [...track.querySelectorAll("img")];
  const ready = Promise.all(imgs.map((im) => (im.decode ? im.decode().catch(() => {}) : Promise.resolve())));
  ready.then(() => {
    let half = track.scrollWidth / 2;
    if (!half) return;
    let x = 0, last = performance.now(), paused = false;
    const bar = document.querySelector(".brandmarq");
    if (bar) {
      bar.addEventListener("pointerdown", () => { paused = true; });
      window.addEventListener("pointerup", () => { paused = false; });
      bar.addEventListener("pointerleave", () => { paused = false; });
    }
    window.addEventListener("resize", () => { half = track.scrollWidth / 2; });
    const step = (now) => {
      const dt = Math.min(100, now - last); last = now;
      if (!paused && half > 0) {
        x -= (half / 30) * (dt / 1000); // one full set per 30s, leftward only
        if (-x >= half) x += half;       // wrap: first set takes over seamlessly
        track.style.transform = `translate3d(${x}px,0,0)`;
      }
      requestAnimationFrame(step);
    };
    requestAnimationFrame(step);
  });
}

function selectTab(btn, focusIt) {
  const tabs = [...document.querySelectorAll("#tabBarEl .tab")];
  tabs.forEach((x) => x.setAttribute("aria-selected", x === btn ? "true" : "false"));
  tabs.forEach((x) => {
    const pg = document.getElementById(x.dataset.page);
    if (pg) pg.hidden = x !== btn;
  });
  if (focusIt) btn.focus();
  if (btn.dataset.page === "trackPageEl") refreshTrack();
  if (btn.dataset.page === "supportPageEl") refreshSupportGate();
}

function initTabs() {
  const tabs = [...document.querySelectorAll("#tabBarEl .tab")];
  tabs.forEach((b) => b.addEventListener("click", () => selectTab(b, false)));
  $("tabBarEl")?.addEventListener("keydown", (e) => {
    const i = tabs.indexOf(document.activeElement);
    if (i < 0) return;
    let n = -1;
    if (e.key === "ArrowRight") n = (i + 1) % tabs.length;
    else if (e.key === "ArrowLeft") n = (i + tabs.length - 1) % tabs.length;
    else if (e.key === "Home") n = 0;
    else if (e.key === "End") n = tabs.length - 1;
    if (n >= 0) { e.preventDefault(); selectTab(tabs[n], true); }
  });
}

const esc = (s) => String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
// Status pills: pending/open = red, processing = blue, resolved/done = green,
// anything else = gray. Same pill style as CERTIFIED.
const statusPill = (s) => {
  const v = String(s ?? "").toLowerCase();
  if (v === "resolved" || v === "done") return `<span class="badge cert">${esc(v.toUpperCase())}</span>`;
  if (v === "processing") return `<span class="badge blue">PROCESSING</span>`;
  if (v === "pending" || v === "open") return `<span class="badge red">${esc(v.toUpperCase())}</span>`;
  return `<span class="badge not">${esc(v.toUpperCase() || "—")}</span>`;
};
const safePhoto = (u) => (typeof u === "string" && /^(https?:|data:image\/)/.test(u) ? u : "");
const safeVideo = (u) => (typeof u === "string" && /^https?:/.test(u) ? u : "");
// Tappable request cards: the header toggles the details below it (client
// My requests + developer Process lists). Open keys survive re-renders.
const openCards = new Set();
const cardHead = (key, top, sum) => `<button type="button" class="reqhead" data-expand="${esc(key)}" aria-expanded="${openCards.has(key)}"><span class="reqtop">${top}<span class="chev">›</span></span><span class="reqsum">${sum}</span></button>`;
const cardDet = (key, inner) => `<div class="tdet" id="det-${esc(key)}"${openCards.has(key) ? "" : " hidden"}>${inner}</div>`;
// Developer notification badge: ids the dev has viewed (expand a process
// card, or Mark all viewed). Stored on this device; the floating badge keeps
// its count until every actionable quote/ticket is viewed.
const devSeenStore = {
  read() { try { return new Set(JSON.parse(localStorage.getItem("dna_dev_seen") || "[]")); } catch { return new Set(); } },
  write(s) { try { localStorage.setItem("dna_dev_seen", JSON.stringify([...s].slice(-500))); } catch {} },
};
let devSeen = devSeenStore.read();
let isDevMode = false;
let lastProcess = { quotes: [], tickets: [] };
function markDevSeen(id) {
  if (!id || devSeen.has(id)) return;
  devSeen.add(id);
  devSeenStore.write(devSeen);
}
const isActionable = (r) => ["pending", "processing", "open"].includes(String(r?.status || "").toLowerCase());
function devUnviewed() {
  return {
    q: lastProcess.quotes.filter((r) => isActionable(r) && !devSeen.has(r.id)),
    t: lastProcess.tickets.filter((r) => isActionable(r) && !devSeen.has(r.id)),
  };
}
function updateDevBadge() {
  const el = $("devBadgeEl"), n = $("devBadgeCountEl");
  if (!el) return;
  const { q, t } = devUnviewed();
  const c = q.length + t.length;
  if (n) n.textContent = c > 99 ? "99+" : String(c);
  el.dataset.q = String(q.length);
  el.dataset.t = String(t.length);
  el.hidden = !(isDevMode && c > 0); // stays until everything is viewed
}
// NEW marker on unviewed actionable process cards (dev sees at a glance
// which quotes/tickets still need reading; removed the moment it's expanded).
const devNewPill = (r) => (isDevMode && isActionable(r) && !devSeen.has(r.id) ? `<span class="badge blue newpill">NEW</span>` : "");
// Warranties: expiry = start + years/months/weeks/days (calendar-aware for
// years/months), so the remaining time counts down by itself from date today.
const warrantyExpiry = (from, d) => {
  const t = new Date(from);
  t.setFullYear(t.getFullYear() + (d.years | 0));
  t.setMonth(t.getMonth() + (d.months | 0));
  return new Date(t.getTime() + (((d.weeks | 0) * 7 + (d.days | 0)) * 86400000));
};
function warrantyLeft(expiresAt, nowMs) {
  const end = new Date(expiresAt).getTime();
  const now = nowMs ?? Date.now();
  const diff = end - now;
  if (!isFinite(end) || diff <= 0) return { expired: true, years: 0, months: 0, weeks: 0, days: 0, hh: 0, mm: 0, ss: 0, ms: Math.min(0, diff || 0) };
  // Full calendar years + months first, then weeks/days/time from the rest.
  const a = new Date(now), b = new Date(end);
  let y = b.getFullYear() - a.getFullYear(), m = b.getMonth() - a.getMonth();
  const anchor = () => { const t = new Date(a); t.setFullYear(t.getFullYear() + y); t.setMonth(t.getMonth() + m); return t; };
  if (anchor() > b) { m--; if (m < 0) { y--; m += 12; } }
  if (m < 0) { y--; m += 12; }
  let rest = Math.max(0, b - anchor());
  const days = Math.floor(rest / 86400000);
  const hh = Math.floor(rest % 86400000 / 3600000), mm = Math.floor(rest % 3600000 / 60000), ss = Math.floor(rest % 60000 / 1000);
  return { expired: false, years: Math.max(0, y), months: Math.max(0, m), weeks: Math.floor(days / 7), days: days % 7, hh, mm, ss, ms: diff };
}
const pad2 = (n) => String(n).padStart(2, "0");
function warrantyLeftText(L) {
  const bits = [];
  if (L.years) bits.push(`${L.years} year${L.years === 1 ? "" : "s"}`);
  if (L.months) bits.push(`${L.months} month${L.months === 1 ? "" : "s"}`);
  if (L.weeks) bits.push(`${L.weeks} week${L.weeks === 1 ? "" : "s"}`);
  if (L.days) bits.push(`${L.days} day${L.days === 1 ? "" : "s"}`);
  if (!bits.length) bits.push("less than a day");
  return `${bits.join(", ")} · ${pad2(L.hh)}:${pad2(L.mm)}:${pad2(L.ss)}`;
}
const fmtDate = (t) => { try { return new Date(t).toLocaleDateString(); } catch { return "—"; } };
// Local mirror of warranties (same device) so the checker still works offline;
// Supabase stays the source of truth across devices.
const localWarranties = {
  read() { try { return JSON.parse(localStorage.getItem("dna_warranties") || "[]"); } catch { return []; } },
  write(w) {
    try {
      const all = localWarranties.read().filter((x) => x.serial !== w.serial);
      all.push(w);
      localStorage.setItem("dna_warranties", JSON.stringify(all));
    } catch {}
  },
  remove(serial) {
    try { localStorage.setItem("dna_warranties", JSON.stringify(localWarranties.read().filter((x) => x.serial !== serial))); } catch {}
  },
};

function quoteSummary(q) {
  try {
    const j = JSON.parse(q.details || "");
    if (j && j.fullName) {
      const fl = j.floors === "Other" && j.floorsOther ? j.floorsOther : j.floors;
      const bits = [j.propertyType, fl, j.billAmount ? `₱${j.billAmount}` : ""].filter(Boolean);
      return `${j.fullName}${bits.length ? " — " + bits.join(" · ") : ""}`;
    }
  } catch {}
  return (q.details || "").slice(0, 90);
}

const LOAD_LABELS = {
  ac: "Air conditioner", fridge: "Refrigerator",
  ricecooker: "Rice cooker", cooker: "Induction cooker", microwave: "Microwave", kettle: "Electric kettle", dispenser: "Water dispenser",
  evcharger: "EV Charger", shower: "Electric shower heater", oven: "Oven", heater: "Water heater",
  ceilingfan: "Standard fan", indfan: "Industrial fan",
  pump: "Water pump", booster: "Booster pump",
  tv: "TV", speakers: "Speaker",
  washer: "Washing machine", autowasher: "Automatic washing machine", dryer: "Dryer", vacuum: "Vacuum", steam: "Steam cleaner", pressure: "Pressure washer",
  stdlights: "Standard lights",
  kitchen_other: "Kitchen others", high_other: "High-powered others", clean_other: "Cleaning others", light_other: "Lighting others",
  // Legacy keys (older saved quotes still render):
  led: "LED lights", outdoor: "Outdoor lights", iron: "Iron",
};
function formatLoads(loads) {
  if (!loads || typeof loads !== "object") return "None listed (optional).";
  const rows = [];
  const hrsTxt = (h) => (h ? ` · ${h} hrs/day` : "");
  for (const [key, label] of Object.entries(LOAD_LABELS)) {
    const it = loads[key];
    if (!it || !it.has) continue;
    const name = it.name ? `${label}: ${it.name}` : label;
    let detail = "Yes";
    const units = Array.isArray(it.units) ? it.units.filter((u) => u && (u.v || u.u || u.h)) : [];
    if (units.length) {
      const list = units.map((u) => {
        const size = [u.v, u.u].filter(Boolean).join(" ");
        if (!size) return u.h ? `${u.h} hrs/day` : "—";
        return size + (u.h ? ` · ${u.h} hrs/day` : "");
      }).join(", ");
      detail = `${it.count || units.length} unit(s): ${list}${hrsTxt(it.hours)}`;
    }
    else if (Array.isArray(it.hp) && it.hp.length) detail = `${it.count || it.hp.length} unit(s): ${it.hp.map((h) => h + " HP").join(", ")}${hrsTxt(it.hours)}`;
    else if (Array.isArray(it.watts) && it.watts.length) detail = `${it.count || it.watts.length} unit(s): ${it.watts.map((w) => w + " W").join(", ")}${hrsTxt(it.hours)}`;
    else if (it.count) detail = `${it.count} unit(s)${hrsTxt(it.hours)}`;
    rows.push(`<div class="kv"><b>${esc(name)}</b><span>${esc(detail)}</span></div>`);
  }
  if (Array.isArray(loads.custom)) {
    for (const c of loads.custom) {
      if (!c || (!c.name && !c.v)) continue;
      rows.push(`<div class="kv"><b>${esc(c.name || "Custom appliance")}</b><span>${esc(`${c.qty || 1} unit(s)${c.v ? ": " + c.v + " " + (c.u || "W") : ""}${c.h ? " · " + c.h + " hrs/day" : ""}`)}</span></div>`);
    }
  }
  return rows.length ? rows.join("") : "None listed (optional).";
}
function quoteDetailsHTML(r) {
  let j = {};
  try { j = JSON.parse(r.details || "{}"); } catch {}
  const a = j.address || {};
  const addr = [a.street, a.barangay, a.municipality, a.city].filter(Boolean).join(", ") || "—";
  const fl = j.floors === "Other" && j.floorsOther ? j.floorsOther : (j.floors || "—");
  const bu = safePhoto(j.billUrl || "");
  const kv = (k, v) => `<div class="kv"><b>${k}</b><span>${v}</span></div>`;
  return kv("Name", esc(j.fullName || r.name || "—"))
    + kv("Contact", esc(j.mobile ? `${j.mobile}${j.email ? " / " + j.email : ""}` : (r.contact || "—")))
    + kv("Address", esc(addr))
    + kv("Property", esc(j.propertyType || r.service || "—"))
    + kv("Usage", esc(j.usage || "—"))
    + kv("Electrical", esc(j.phase || "—"))
    + kv("Floors", esc(fl))
    + kv("Monthly bill", esc(j.billAmount ? "₱" + j.billAmount : "—") + (j.billFile ? ` (${esc(j.billFile)})` : "") + (bu ? ` <a href="${esc(j.billUrl)}" target="_blank" rel="noopener">View file</a>` : ""))
    + kv("Submitted", esc(r.created_at ? new Date(r.created_at).toLocaleString() : "—"))
    + `<div class="kv"><b>Appliances</b><span></span></div>` + formatLoads(j.loads);
}
function ticketDetailsHTML(r) {
  const kv = (k, v) => `<div class="kv"><b>${k}</b><span>${v}</span></div>`;
  const ph = Array.isArray(r.photos) ? r.photos.map(safePhoto).filter(Boolean) : [];
  const vh = Array.isArray(r.videos) ? r.videos.map(safeVideo).filter(Boolean) : [];
  return kv("Name", esc(r.name || "—"))
    + kv("Contact", esc(r.contact || "—"))
    + kv("Serial", esc(r.serial || "—"))
    + kv("Issue", esc(r.issue || "—"))
    + kv("Submitted", esc(r.created_at ? new Date(r.created_at).toLocaleString() : "—"))
    + (ph.length ? `<div class="kv"><b>Photos</b><span>${ph.map((u) => `<a href="${esc(u)}" target="_blank" rel="noopener">View</a>`).join(" · ")}</span></div>` : "")
    + (vh.length ? `<div class="kv"><b>Videos</b><span>${vh.map((u, i) => `<a href="${esc(u)}" target="_blank" rel="noopener">🎬 Video ${i + 1}</a>`).join(" · ")}</span></div>` : "");
}

// Fast top progress bar for manual Refresh taps: sweeps 0→88% at once,
// completes to 100% when the refresh settles (min ~0.6s so it's visible
// even on cache/no-change hits). Background auto-ticks don't use this.
let refreshBarT = null;
function refreshBarStart() {
  const b = $("refreshBarEl"); if (!b) return;
  clearTimeout(refreshBarT);
  b.hidden = false;
  b.style.transition = "none"; b.style.width = "0%";
  void b.offsetWidth;
  b.style.transition = "width .55s ease-out"; b.style.width = "88%";
}
function refreshBarDone() {
  const b = $("refreshBarEl"); if (!b) return;
  b.style.transition = "width .15s ease-out"; b.style.width = "100%";
  clearTimeout(refreshBarT);
  refreshBarT = setTimeout(() => { b.hidden = true; b.style.width = "0%"; }, 200);
}
function withRefreshBar(fn) {  return (...a) => {
    refreshBarStart();
    const min = new Promise((r) => setTimeout(r, 600));
    Promise.resolve()
      .then(() => fn(...a))
      .catch(() => {})
      .finally(() => { min.then(refreshBarDone); });
  };
}
// Global tap ripple: instant gold ripple where the finger landed, on any tap.
document.addEventListener("pointerdown", (e) => {
  try {
    if (!e.target.closest("button, a, .qpill")) return;
    const s = document.createElement("span");
    s.className = "taprip";
    s.style.left = e.clientX + "px";
    s.style.top = e.clientY + "px";
    document.body.appendChild(s);
    setTimeout(() => s.remove(), 500);
  } catch {}
}, { passive: true });
async function refreshTrack() {  if (refreshTrack.busy) return; refreshTrack.busy = true;
  try {
    // Privacy: pass the signed-in email so listMine only returns this
    // account's own rows (device ids + owner_email match). Other users'
    // quotes/tickets never reach the client UI.
    const { quotes, tickets } = await listMine(cfg, myEmail);
    lastMine = { quotes, tickets }; // snapshot for owned-record presence + invites
    // 1s freshness WITHOUT screen flicker: skip re-render when nothing changed.
    const sig = JSON.stringify([quotes, tickets]);
    if (sig === refreshTrack._sig) { heartbeatMyCalls(); return; }
    refreshTrack._sig = sig;
    const qe = $("trackQuotesEl"), te = $("trackTicketsEl");
    // Client My requests: tappable cards tulad ng developer (header toggles details).
    // Pag may Supabase: invitation-driven ang pag-join — bottom sheet ang
    // lalabas kapag nasa loob na ng video call si developer (auto-invite +
    // manual Invite sa dev side), kaya walang static Join button. Pag walang
    // Supabase (demo/offline): Join button pa rin, dahil walang invitation.
    const inviteMode = !!(cfg?.supabaseUrl && cfg?.supabaseAnonKey);
    const clientCall = (id, kind, status) => {
      if (status !== "processing") return "";
      if (!inviteMode) return `<div class="row"><button type="button" data-call="${esc(id)}" data-ckind="${kind}">📞 Join video call</button></div>`;
      return `<div class="muted">📩 Wait for the technician's video call invitation.</div>`;
    };
    if (qe) qe.innerHTML = quotes.length ? quotes.slice(0, 10).map((q) => {
      const key = "cq-" + q.id;
      const top = `<b>${esc(q.id)}</b> — ${esc(q.service || "Quote")} ${statusPill(q.status)}`;
      const sum = `${esc(quoteSummary(q))}<br><span>${esc(q.contact || "")}</span>`;
      return `<div class="t">${cardHead(key, top, sum)}${cardDet(key, quoteDetailsHTML(q))}${clientCall(q.id, "q", q.status)}</div>`;
    }).join("") : "No quotes yet.";
    if (te) te.innerHTML = tickets.length ? tickets.slice(0, 10).map((t) => {
      const key = "ct-" + t.id;
      const top = `<b>${esc(t.id)}</b> ${statusPill(t.status)}`;
      const sum = esc((t.issue || "").slice(0, 90));
      const ph = Array.isArray(t.photos) ? t.photos.map(safePhoto).filter(Boolean).slice(0, 3).map((u) => `<img src="${u}" loading="lazy" alt="" />`).join("") : "";
      return `<div class="t">${cardHead(key, top, sum)}${cardDet(key, ticketDetailsHTML(t) + (ph ? `<div>${ph}</div>` : ""))}${clientCall(t.id, "t", t.status)}</div>`;
    }).join("") : "No tickets yet.";
    heartbeatMyCalls(); // mark my owned records seen-now (dev sees live online)
    const qd = $("myQuotesDesc");
    if (qd) qd.textContent = quotes.length ? `${quotes.length} quote request${quotes.length > 1 ? "s" : ""} — tap to view` : "No quote requests yet — tap to view";
    const td = $("myTicketsDesc");
    if (td) td.textContent = tickets.length ? `${tickets.length} support ticket${tickets.length > 1 ? "s" : ""} — tap to view` : "No support tickets yet — tap to view";
    refreshMyWarranties(); // signed-in client's warranties, automatic (own tick, no flicker)
  } catch (e) { log("track: " + (e.message || e)); }
  finally { refreshTrack.busy = false; }
}

// Rooms I own: device-filed records + Supabase records stamped with my email.
// Device covers logged-out filers; owner_email covers any device I'm signed in on.
function myCallRooms(processingOnly) {
  const map = new Map();
  const put = (kind, id, status) => {
    if (!id) return;
    if (processingOnly && status !== "processing") return;
    map.set("dna-" + id, { kind, id });
  };
  for (const r of deviceRecords()) put(r.kind, r.id, r.status);
  const em = (myEmail || "").toLowerCase();
  if (em) {
    for (const q of lastMine.quotes) if ((q.owner_email || "").toLowerCase() === em) put("q", q.id, q.status);
    for (const t of lastMine.tickets) if ((t.owner_email || "").toLowerCase() === em) put("t", t.id, t.status);
  }
  return [...map.values()];
}

// Online presence: every signed-in account stamps clients.last_seen (~every
// 30s). Developers see a live ONLINE dot per client in the ledger sections,
// updating every second via the ticker below (no re-render).
const ONLINE_WINDOW_MS = 90000; // seen within the last 90s = online
async function heartbeatPresence() {
  try {
    if (!cfg?.supabaseUrl || !cfg?.supabaseAnonKey || !myEmail) return;
    const now = Date.now();
    if (now - (heartbeatPresence._last || 0) < 30000) return;
    heartbeatPresence._last = now;
    const { getSupabase: gs } = await import("./supabase-client.js");
    const sb = await gs(cfg);
    const { error } = await sb.from("clients").upsert({ email: myEmail, last_seen: new Date().toISOString() }, { onConflict: "email" });
    if (error) throw error;
    heartbeatPresence._warned = false;
  } catch (e) {
    // Log only the first failure per session (missing last_seen column, etc.)
    // so a broken presence write is visible instead of silently always-offline.
    if (!heartbeatPresence._warned) { heartbeatPresence._warned = true; log("presence heartbeat: " + (e.message || e)); }
  }
}
const isOnlineSeen = (seen) => {
  const t = new Date(seen).getTime();
  return isFinite(t) && Date.now() - t < ONLINE_WINDOW_MS;
};
// Human "last active" for offline dots (online dots just say "online").
function seenAgoText(seen, now) {
  const t = new Date(seen).getTime();
  if (!isFinite(t)) return "offline";
  const s = Math.max(0, Math.floor(((now ?? Date.now()) - t) / 1000));
  if (s < 60) return "active just now";
  if (s < 3600) return `active ${Math.floor(s / 60)}m ago`;
  if (s < 86400) return `active ${Math.floor(s / 3600)}h ago`;
  return `active ${Math.floor(s / 86400)}d ago`;
}
const presenceLabel = (seen, now) => (isOnlineSeen(seen) ? "online" : seenAgoText(seen, now));
const presenceHTML = (seen, email) => `<span class="presence${isOnlineSeen(seen) ? " on" : ""}" data-em="${esc(email || "")}" data-seen="${esc(seen || "")}"><i></i><b>${esc(presenceLabel(seen))}</b></span>`;
// Presence-only patch: refresh ONLINE dots + menu counts from a fresh fetch
// WITHOUT rebuilding any row — the developer's scroll, taps, and open rows
// are never disturbed by background ticks.
function patchLedgerPresence(data) {
  const seenByEmail = {};
  for (const r of data || []) seenByEmail[String(r.email || "").toLowerCase()] = r.last_seen || "";
  let nCert = 0, onCert = 0, nUncert = 0, onUncert = 0;
  document.querySelectorAll("#ledgerCertifiedEl .presence[data-em], #ledgerUncertifiedEl .presence[data-em]").forEach((s) => {
    const v = seenByEmail[String(s.dataset.em || "").toLowerCase()];
    if (v !== undefined) s.dataset.seen = v;
    const on = isOnlineSeen(s.dataset.seen);
    s.classList.toggle("on", on);
    const b = s.querySelector("b");
    if (b) b.textContent = on ? "online" : seenAgoText(s.dataset.seen);
    if (s.closest("#ledgerCertifiedEl")) { nCert++; if (on) onCert++; }
    else { nUncert++; if (on) onUncert++; }
  });
  const cd = $("devCertifiedDesc"), ud = $("devUncertifiedDesc");
  if (cd && nCert) cd.textContent = `${nCert} certified · ${onCert} online — tap to view`;
  if (ud && nUncert) ud.textContent = `${nUncert} waiting · ${onUncert} online — tap to view`;
}
function tickPresenceDots() {
  const now = Date.now();
  document.querySelectorAll(".presence[data-seen]").forEach((s) => {
    try {
      const t = new Date(s.dataset.seen).getTime();
      const on = isFinite(t) && now - t < ONLINE_WINDOW_MS;
      s.classList.toggle("on", on);
      const b = s.querySelector("b");
      if (b) b.textContent = on ? "online" : seenAgoText(s.dataset.seen, now);
    } catch {}
  });
}

// Client presence heartbeat: mark my owned rooms seen-now (dev sees live online).
async function heartbeatMyCalls() {
  try {
    if (!cfg?.supabaseUrl || !cfg?.supabaseAnonKey) return;
    const mine = myCallRooms(false); // any status: presence first, invites stay processing-only
    if (!mine.length) return;
    const { getSupabase: gs } = await import("./supabase-client.js");
    const sb = await gs(cfg);
    let em2 = null;
    try { em2 = (await sb.auth.getSession()).data?.session?.user?.email || null; } catch {}
    const now = new Date().toISOString();
    await sb.from("call_rooms").upsert(mine.map((r) => ({
      room: "dna-" + r.id, record_kind: r.kind, record_id: r.id,
      client_email: em2, client_seen: now, updated_at: now,
    })), { onConflict: "room" });
  } catch {}
}

async function refreshProcess() {
  const qe = $("processQuotesEl"), te = $("processTicketsEl");
  if (!qe && !te) return;
  if (refreshProcess.busy) return; refreshProcess.busy = true;
  try {
    const { getSupabase } = await import("./supabase-client.js");
    const sb = await getSupabase(cfg);
    const [q, t] = await Promise.all([
      sb.from("quotes").select("*").order("created_at", { ascending: false }).limit(50),
      sb.from("tickets").select("*").order("created_at", { ascending: false }).limit(50),
    ]);
    if (q.error) throw q.error;
    if (t.error) throw t.error;
    lastProcess = { quotes: q.data || [], tickets: t.data || [] };
    updateDevBadge(); // badge counts unviewed even when the list didn't change
    // 1s freshness WITHOUT screen flicker: skip re-render when nothing changed.
    // (Check BEFORE touching the DOM — never blank the lists on a no-change tick.)
    const sig = JSON.stringify([q.data, t.data]);
    if (sig === refreshProcess._sig) return;
    refreshProcess._sig = sig;
    const btn = (id, act, label) => `<button type="button" data-pid="${esc(id)}" data-act="${act}">${label}</button>`;
    if (qe) qe.innerHTML = q.data.length ? q.data.map((r) => {
      const key = "dq-" + r.id;
      const top = `<b>${esc(r.id)}</b> ${devNewPill(r)} ${statusPill(r.status)}`;
      const sum = `${esc(quoteSummary(r))}<br><span>${esc(r.contact || "")}</span>${r.owner_email ? `<br><span>👤 ${esc(r.owner_email)}</span>` : ""}`;
      const acts = `<div class="row">${r.status === "processing" ? btn(r.id, "q-call", "📞 Call client") : ""}${btn(r.id, "q-processing", "Process")}${btn(r.id, "q-done", "Done")}${btn(r.id, "q-cancelled", "Cancel")}${btn(r.id, "q-del", "Delete")}</div>`;
      return `<div class="t">${cardHead(key, top, sum)}${cardDet(key, quoteDetailsHTML(r))}${acts}</div>`;
    }).join("") : "No quotes.";
    if (te) te.innerHTML = t.data.length ? t.data.map((r) => {
      const key = "dt-" + r.id;
      const top = `<b>${esc(r.id)}</b> ${devNewPill(r)} ${statusPill(r.status)}`;
      const sum = `${esc((r.issue || "").slice(0, 90))}${r.owner_email ? `<br><span>👤 ${esc(r.owner_email)}</span>` : ""}`;
      const acts = `<div class="row">${r.status === "processing" ? btn(r.id, "t-call", "📞 Call client") : ""}${btn(r.id, "t-processing", "Process")}${btn(r.id, "t-resolved", "Resolve")}${btn(r.id, "t-cancelled", "Cancel")}${btn(r.id, "t-del", "Delete")}</div>`;
      return `<div class="t">${cardHead(key, top, sum)}${cardDet(key, ticketDetailsHTML(r))}${acts}</div>`;
    }).join("") : "No tickets.";
  } catch (e) {
    const msg = "Process: " + (e.message || e);
    if (qe) qe.textContent = msg;
    log(msg);
  }
  finally { refreshProcess.busy = false; }
}

function warrantyRowHTML(w) {
  const L = warrantyLeft(w.expires_at);
  const pill = L.expired ? `<span class="badge red">EXPIRED</span>` : `<span class="badge cert">VALID</span>`;
  const left = L.expired
    ? `expired ${esc(fmtDate(w.expires_at))}`
    : `left: <span class="cd" data-exp="${esc(w.expires_at)}">${esc(warrantyLeftText(L))}</span>`;
  return `<div class="wrow"><b>${esc(w.serial)}</b> ${pill}<br><span>${esc(w.product || "—")} · until ${esc(fmtDate(w.expires_at))} · ${left}</span><div class="row"><button type="button" data-email="${esc(w.client_email || "")}" data-serial="${esc(w.serial)}" data-act="ledger-warranty-del">Remove warranty</button></div></div>`;
}

// Client's own warranties (Track tab → My warranties): fetched automatically
// for the signed-in account, remaining time ticks live every second.
async function refreshMyWarranties() {
  if (refreshMyWarranties.busy) return; refreshMyWarranties.busy = true;
  try {
    const el = $("trackWarrantiesEl"), desc = $("myWarrantiesDesc");
    if (!el) return;
    if (!myEmail) {
      el.textContent = "Log in with your account to see your warranties (Profile tab).";
      if (desc) desc.textContent = "Log in to see your warranties";
      return;
    }
    const firstPaint = !el.dataset.done;
    if (firstPaint) el.textContent = "Loading…";
    let rows = [];
    try {
      const { getSupabase } = await import("./supabase-client.js");
      const sb = await getSupabase(cfg);
      const { data, error } = await sb.from("warranties").select("*").ilike("client_email", myEmail).order("expires_at", { ascending: true }).limit(100);
      if (error) throw error;
      rows = data || [];
      refreshMyWarranties._warned = false;
    } catch (e) {
      rows = localWarranties.read().filter((w) => String(w.client_email || "").toLowerCase() === String(myEmail).toLowerCase());
      if (!refreshMyWarranties._warned) { refreshMyWarranties._warned = true; log("warranties: " + (e.message || e)); }
    }
    // Re-render only when the list really changed — background ticks never
    // blank or rebuild the client's existing view.
    const sig = JSON.stringify([myEmail, rows]);
    if (sig === refreshMyWarranties._sig) return;
    refreshMyWarranties._sig = sig;
    el.dataset.done = "1";
    if (desc) desc.textContent = rows.length ? `${rows.length} product${rows.length > 1 ? "s" : ""} under warranty — tap to view` : "No warranties yet — tap to view";
    el.innerHTML = rows.length ? rows.map((w) => {
      const L = warrantyLeft(w.expires_at);
      const pill = L.expired ? `<span class="badge red">EXPIRED</span>` : `<span class="badge cert">VALID</span>`;
      const foot = L.expired
        ? `Expired on ${esc(fmtDate(w.expires_at))}. File a ticket and we will help.`
        : `<span class="cd" data-exp="${esc(w.expires_at)}">${esc(warrantyLeftText(L))}</span> left`;
      return `<div class="t"><b>${esc(w.product || "Product/Service")}</b> ${pill}<br><span>Serial ${esc(w.serial)} · covered ${esc(fmtDate(w.start_at))} → ${esc(fmtDate(w.expires_at))}</span><div class="wcount">${foot}</div></div>`;
    }).join("") : "No warranties yet — they appear here after DNA-RJ2 certifies your installation.";
  } finally { refreshMyWarranties.busy = false; }
}
// Live ticker: every [data-exp] countdown on the page (client warranties +
// dev ledger rows) counts down in real time without re-rendering.
function tickWarrantyCountdowns() {
  const now = Date.now();
  document.querySelectorAll("[data-exp]").forEach((s) => {
    try {
      const L = warrantyLeft(s.dataset.exp, now);
      s.textContent = L.expired ? "expired" : warrantyLeftText(L);
    } catch {}
  });
}

async function refreshLedgerSections(force) {
  if (refreshLedgerSections.busy) return; refreshLedgerSections.busy = true;
  const ce = $("ledgerCertifiedEl"), ue = $("ledgerUncertifiedEl");
  try {
    if (!ce && !ue) return;
    // Auto ticks (every second) reuse fresh data; only refetch every 15s
    // unless forced (manual Refresh, or a save/delete just changed data).
    if (!force && Date.now() - (refreshLedgerSections._last || 0) < 15000 && (ce.dataset.done || ue.dataset.done)) return;
    // First paint only shows Loading… — background ticks must NEVER blank
    // the developer's existing view (that reset scroll and killed taps).
    if (!ce.dataset.done && !ue.dataset.done) {
      if (ce) ce.textContent = "Loading…";
      if (ue) ue.textContent = "Loading…";
    }
    const { getSupabase } = await import("./supabase-client.js");
    const sb = await getSupabase(cfg);
    const { data, error } = await sb.from("clients").select("*").order("created_at", { ascending: false }).limit(200);
    if (error) throw error;
    let warr = [];
    try {
      const w = await sb.from("warranties").select("*").order("expires_at", { ascending: true }).limit(500);
      if (w.error) throw w.error;
      warr = w.data || [];
    } catch (we) { log("ledger warranties: " + (we.message || we) + " — run the setup SQL to enable warranties."); }
    // Stable signature (volatile last_seen excluded): a full re-render happens
    // ONLY when membership, certification, or warranties really changed.
    const sig = JSON.stringify([
      data.map((r) => [r.email, r.is_certified, r.certified_at, r.created_at]),
      warr.map((w) => [w.serial, w.client_email, w.product, w.years, w.months, w.weeks, w.days, w.start_at, w.expires_at]),
    ]);
    patchLedgerPresence(data); // live dots + counts first, rows untouched
    if (sig === refreshLedgerSections._sig) { refreshLedgerSections._last = Date.now(); return; }
    refreshLedgerSections._sig = sig;
    const byEmail = {};
    for (const w of warr) {
      const k = String(w.client_email || "").toLowerCase();
      (byEmail[k] = byEmail[k] || []).push(w);
    }
    const row = (r) => {
      const ws = (byEmail[String(r.email || "").toLowerCase()] || []).map(warrantyRowHTML).join("");
      const em = esc(r.email);
      const acts = r.is_certified
        ? `<div class="row"><button type="button" data-email="${em}" data-act="ledger-cert">Certify</button><button type="button" data-email="${em}" data-act="ledger-uncert">Remove</button><button type="button" data-email="${em}" data-act="ledger-del">Delete</button></div>`
        : `<div class="row"><button type="button" data-email="${em}" data-act="ledger-cert">Certify</button><button type="button" data-email="${em}" data-act="ledger-del">Delete</button></div>`;
      return `<div class="t"><b>${em}</b>${presenceHTML(r.last_seen, r.email)}<span class="badge ${r.is_certified ? "cert" : "not"}">${r.is_certified ? "CERTIFIED" : "not certified"}</span><br><span>Signed up ${esc(r.created_at ? new Date(r.created_at).toLocaleDateString() : "—")}${r.certified_at ? " · Certified " + esc(new Date(r.certified_at).toLocaleDateString()) : ""}</span>${ws}${acts}</div>`;
    };
    const cert = data.filter((r) => r.is_certified), uncert = data.filter((r) => !r.is_certified);
    const onCount = (arr) => arr.filter((r) => isOnlineSeen(r.last_seen)).length;
    if (ce) ce.innerHTML = cert.length ? cert.map(row).join("") : "No certified clients yet.";
    if (ue) ue.innerHTML = uncert.length ? uncert.map(row).join("") : "No non-certified clients — everyone is certified.";
    const cd = $("devCertifiedDesc"), ud = $("devUncertifiedDesc");
    if (cd) cd.textContent = cert.length ? `${cert.length} certified · ${onCount(cert)} online — tap to view` : "No certified clients yet — tap to view";
    if (ud) ud.textContent = uncert.length ? `${uncert.length} waiting · ${onCount(uncert)} online — tap to view` : "All clear — tap to view";
    refreshLedgerSections._last = Date.now();
    if (ce) ce.dataset.done = "1";
    if (ue) ue.dataset.done = "1";
  } catch (e) {
    const msg = "Ledger: " + (e.message || e);
    if (ce) ce.textContent = msg;
    if (ue) ue.textContent = msg;
    log(msg);
  } finally { refreshLedgerSections.busy = false; }
}

// Certify dialog: developer types a custom serial + product/service + duration
// (years/months/weeks/days). The remaining time counts down by itself from today.
let certEmail = null, certTick = null;
const CERT_PRESETS = {
  panels: { product: "Solar panels", years: 15, months: 0, weeks: 0, days: 0 },
  deye: { product: "Deye inverter", years: 10, months: 0, weeks: 0, days: 0 },
  battery: { product: "LiFePO₄ battery", years: 8, months: 0, weeks: 0, days: 0 },
  work: { product: "Workmanship", years: 2, months: 0, weeks: 0, days: 0 },
};
function certRowHTML(n, p) {
  p = p || {};
  return `<div class="certrow"><div class="certrowhead"><b>Product #${n}</b><button type="button" data-certremove>Remove</button></div>`
    + `<label class="fld">Custom serial number<input type="text" class="cSerial" placeholder="e.g. DNA-2026-0001" autocomplete="off" value="${esc(p.serial || "")}" /></label>`
    + `<label class="fld">Product / Service<input type="text" class="cProduct" placeholder="e.g. Deye 6kW Hybrid Inverter" autocomplete="off" value="${esc(p.product || "")}" /></label>`
    + `<div class="certgrid">`
    + `<label class="fld">Years<input type="number" class="cYears" min="0" max="50" value="${p.years | 0}" /></label>`
    + `<label class="fld">Months<input type="number" class="cMonths" min="0" max="36" value="${p.months | 0}" /></label>`
    + `<label class="fld">Weeks<input type="number" class="cWeeks" min="0" max="52" value="${p.weeks | 0}" /></label>`
    + `<label class="fld">Days<input type="number" class="cDays" min="0" max="365" value="${p.days | 0}" /></label>`
    + `</div><div class="certlive" data-live></div></div>`;
}
function certAddRow(preset) {
  const box = $("certRowsEl");
  if (!box) return null;
  // Fill an untouched empty row first instead of stacking blanks.
  const empty = [...box.querySelectorAll(".certrow")].find((r) =>
    !r.querySelector(".cSerial").value.trim() && !r.querySelector(".cProduct").value.trim()
    && !(+r.querySelector(".cYears").value || +r.querySelector(".cMonths").value || +r.querySelector(".cWeeks").value || +r.querySelector(".cDays").value));
  if (empty && preset) {
    empty.querySelector(".cProduct").value = preset.product;
    empty.querySelector(".cYears").value = preset.years;
    empty.querySelector(".cMonths").value = preset.months;
    empty.querySelector(".cWeeks").value = preset.weeks;
    empty.querySelector(".cDays").value = preset.days;
    refreshCertLive();
    try { empty.querySelector(".cSerial").focus(); } catch {}
    return empty;
  }
  const n = box.querySelectorAll(".certrow").length + 1;
  box.insertAdjacentHTML("beforeend", certRowHTML(n, preset));
  refreshCertLive();
  try { box.lastElementChild.querySelector(preset ? ".cSerial" : ".cSerial").focus(); } catch {}
  return box.lastElementChild;
}
function certRows() {
  return [...($("certRowsEl")?.querySelectorAll(".certrow") || [])].map((r) => ({
    el: r,
    serial: (r.querySelector(".cSerial").value || "").trim().toUpperCase(),
    product: (r.querySelector(".cProduct").value || "").trim(),
    years: Math.max(0, parseInt(r.querySelector(".cYears").value || "0", 10) || 0),
    months: Math.max(0, parseInt(r.querySelector(".cMonths").value || "0", 10) || 0),
    weeks: Math.max(0, parseInt(r.querySelector(".cWeeks").value || "0", 10) || 0),
    days: Math.max(0, parseInt(r.querySelector(".cDays").value || "0", 10) || 0),
  }));
}
function refreshCertLive() {
  const box = $("certRowsEl");
  if (!box || $("certDialogEl")?.hidden) return;
  box.querySelectorAll(".certrow").forEach((r, i) => {
    const live = r.querySelector("[data-live]");
    if (!live) return;
    const q = (s) => Math.max(0, parseInt(r.querySelector(s).value || "0", 10) || 0);
    const total = q(".cYears") + q(".cMonths") + q(".cWeeks") + q(".cDays");
    if (!total) { live.innerHTML = `Enter a warranty length above — years, months, weeks or days.`; return; }
    const exp = warrantyExpiry(Date.now(), { years: q(".cYears"), months: q(".cMonths"), weeks: q(".cWeeks"), days: q(".cDays") });
    const L = warrantyLeft(exp.getTime());
    live.innerHTML = `Covers until <b>${esc(fmtDate(exp))}</b> · Remaining: <span class="cd">${esc(warrantyLeftText(L))}</span>`;
  });
  // Keep the Product # labels in order after removals.
  box.querySelectorAll(".certrow").forEach((r, i) => { const b = r.querySelector(".certrowhead b"); if (b) b.textContent = `Product #${i + 1}`; });
}
function openCertDialog(email) {
  certEmail = email;
  if ($("certEmailEl")) $("certEmailEl").textContent = email;
  if ($("certRowsEl")) $("certRowsEl").innerHTML = "";
  certAddRow(null); // start with one blank product row
  if ($("certNoteEl")) $("certNoteEl").textContent = "Warranties start today and count down by themselves.";
  if ($("certDialogEl")) $("certDialogEl").hidden = false;
  refreshCertLive();
  if (certTick) clearInterval(certTick);
  certTick = setInterval(refreshCertLive, 1000);
}
function closeCertDialog() {
  if ($("certDialogEl")) $("certDialogEl").hidden = true;
  if (certTick) { clearInterval(certTick); certTick = null; }
  certEmail = null;
}

async function refreshSupportGate() {
  const el = $("supportGateEl");
  if (!el) return;
  try {
    const { getSupabase } = await import("./supabase-client.js");
    const sb = await getSupabase(cfg);
    const { data: { session } } = await sb.auth.getSession();
    if (!session?.user) { el.textContent = "Log in with your account to report an issue (Profile tab)."; return; }
    if (isDeveloper(session.user)) { el.textContent = `Signed in as ${session.user.email} (developer).`; return; }
    const { data, error } = await sb.from("clients").select("is_certified").eq("email", session.user.email).single();
    if (error && error.code !== "PGRST116") throw error;
    el.textContent = data?.is_certified
      ? `Verified client: ${session.user.email}.`
      : "Your account is not yet certified — reporting unlocks after DNA-RJ2 verifies your installation.";
  } catch { el.textContent = "Account verification unavailable — please try again later."; }
}

function fileToDataUrl(file) {
  return new Promise((res, rej) => {
    const r = new FileReader();
    r.onload = () => res(r.result);
    r.onerror = rej;
    r.readAsDataURL(file);
  });
}
async function compressPhoto(file) {
  const raw = await fileToDataUrl(file);
  const img = await new Promise((res, rej) => {
    const i = new Image();
    i.onload = () => res(i);
    i.onerror = rej;
    i.src = raw;
  });
  const max = 1280;
  const scale = Math.min(1, max / Math.max(img.width, img.height));
  const w = Math.max(1, Math.round(img.width * scale)), h = Math.max(1, Math.round(img.height * scale));
  const c = document.createElement("canvas");
  c.width = w; c.height = h;
  c.getContext("2d").drawImage(img, 0, 0, w, h);
  return c.toDataURL("image/jpeg", 0.8);
}
async function uploadTicketVideos(files) {
  if (!files.length || !cfg.supabaseUrl || !cfg.supabaseAnonKey) return null;
  try {
    const { getSupabase } = await import("./supabase-client.js");
    const sb = await getSupabase(cfg);
    const urls = [];
    for (const f of files) {
      const ext = ((f.name || "").split(".").pop() || "mp4").toLowerCase().replace(/[^a-z0-9]/g, "") || "mp4";
      const path = `tv${Date.now()}-${Math.random().toString(36).slice(2, 8)}.${ext}`;
      const { error } = await sb.storage.from("ticket-photos").upload(path, f, { contentType: f.type || "video/mp4" });
      if (error) return null;
      const { data } = sb.storage.from("ticket-photos").getPublicUrl(path);
      if (data?.publicUrl) urls.push(data.publicUrl);
    }
    return urls.length ? urls : null;
  } catch { return null; }
}
// Diagnostic: is the uploaded photo actually downloadable by anyone
// (the phone's notification fetcher included)? Fire-and-forget — logs verdict.
async function checkPhotoPublic(url) {
  try {
    const r = await fetch(url, { method: "HEAD" });
    log(`photo public check: HTTP ${r.status}${r.ok ? " (OK — makikita ng phone ang picture)" : " — HINDI public ang photo! I-run ang photo-bucket-public.sql sa Supabase."}.`);
  } catch (e) {
    log("photo public check: blocked (" + (e?.message || e) + ") — baka offline; subukang buksan ang photo URL sa browser.");
  }
}
async function uploadPhotosToSupabase(photos) {
  if (!photos.length || !cfg.supabaseUrl || !cfg.supabaseAnonKey) return null;
  try {
    const { getSupabase } = await import("./supabase-client.js");
    const sb = await getSupabase(cfg);
    const urls = [];
    for (const d of photos) {
      try {
        const blob = await (await fetch(d)).blob();
        const path = `t${Date.now()}-${Math.random().toString(36).slice(2, 8)}.jpg`;
        const { error } = await sb.storage.from("ticket-photos").upload(path, blob, { contentType: "image/jpeg" });
        if (error) { log("photo upload skipped: " + (error.message || error)); continue; }
        const { data } = sb.storage.from("ticket-photos").getPublicUrl(path);
        if (data?.publicUrl) urls.push(data.publicUrl);
      } catch (e) { log("photo upload skipped: " + (e?.message || e)); continue; }
    }
    return urls.length ? urls : null;
  } catch { return null; }
}

let booted = false;
async function boot() {
  if (booted) return; booted = true;
  log("app " + APP_VERSION + " booted.");
  import("./push-client.js").then(async (m) => {
    try {
      const v0 = await m.getActiveSwVersion();
      log("push SW: " + v0 + ".");
      if (/^old/i.test(v0)) {
        log("push SW: nag-a-update sa bago…");
        log("push SW after update: " + await m.updateSw() + ".");
      }
    } catch {}
  }).catch(() => {});
  initTabs();
  initScrollAutoplay();
  tickClock(); setInterval(tickClock, 10000);
  tickWarrantyCountdowns(); setInterval(tickWarrantyCountdowns, 1000);
  tickPresenceDots(); setInterval(tickPresenceDots, 1000); // ONLINE dots flip live every second
  paintCompany();
  paint();
  applyAdmin();
  let avatarTaps = 0;
  on("avatarEl", () => {
    avatarTaps++;
    if (avatarTaps >= 5) { adminUnlocked = true; applyAdmin(); refreshAuth(); log("admin: unlocked."); }
  });
  // Media protection: block right-click / long-press save on photos & videos only
  // (inputs and text keep their normal menu so copy/paste still works).
  document.addEventListener("contextmenu", (e) => {
    if (e.target?.closest?.("img, video")) e.preventDefault();
  });
  document.querySelectorAll("img").forEach((i) => { i.draggable = false; });
  // Tap animation for the Messenger / Maps intent rows.
  document.querySelectorAll(".msgrow").forEach((a) => {
    a.addEventListener("click", () => {
      a.classList.remove("tapped");
      void a.offsetWidth; // restart the keyframe animation
      a.classList.add("tapped");
    });
    a.addEventListener("animationend", () => a.classList.remove("tapped"));
  });
  new MutationObserver((muts) => {
    for (const m of muts) for (const n of m.addedNodes) {
      if (n.nodeType !== 1) continue;
      if (n.tagName === "IMG") n.draggable = false;
      n.querySelectorAll?.("img").forEach((i) => { i.draggable = false; });
    }
  }).observe(document.body, { childList: true, subtree: true });
  // Custom video controls per .vidwrap (no native controls = no browser Download menu).
  document.querySelectorAll(".vidwrap").forEach((wrap) => {
    const v = wrap.querySelector("video.projvid"),
      pp = wrap.querySelector(".vidplay"),
      pm = wrap.querySelector(".vidmute"),
      pf = wrap.querySelector(".vidprog i");
    if (!v) return;
    const sync = () => {
      if (pp) pp.textContent = v.paused ? "▶" : "❚❚";
      if (pm) pm.textContent = v.muted ? "🔇" : "🔊";
    };
    v.addEventListener("click", () => { if (v.paused) v.play().catch(() => {}); else v.pause(); });
    v.addEventListener("play", sync); v.addEventListener("pause", sync);
    v.addEventListener("timeupdate", () => { if (pf && v.duration) pf.style.width = (v.currentTime / v.duration * 100) + "%"; });
    if (pp) pp.addEventListener("click", () => { if (v.paused) v.play().catch(() => {}); else v.pause(); });
    if (pm) pm.addEventListener("click", () => { v.muted = !v.muted; sync(); });
    sync();
  });
  // Swipe + dots slider. Fires "slidechange" on slidesEl; tracks active index
  // in slidesEl.dataset.active so video autoplay knows which slide is showing.
  // opts.autoMs: auto-advance every X ms, wrapping infinitely (photos).
  // opts.advanceOnEnded: go to next (wrapping) when the active video ends.
  const initSlider = (sliderEl, slidesEl, dotsEl, label, opts = {}) => {
    if (!sliderEl || !slidesEl || !dotsEl) return () => {};
    const n = slidesEl.children.length;
    let pi = 0, tx = 0, timer = null;
    slidesEl.dataset.active = "0";
    const dots = [];
    for (let i = 0; i < n; i++) {
      const d = document.createElement("button");
      d.type = "button"; d.className = "dot" + (i === 0 ? " on" : "");
      d.setAttribute("aria-label", label + " " + (i + 1));
      d.addEventListener("click", () => go(i));
      dotsEl.appendChild(d); dots.push(d);
    }
    const fitH = () => {
      const c = slidesEl.children[pi];
      if (c && c.offsetHeight > 0) slidesEl.style.height = c.offsetHeight + "px";
    };
    const go = (i, auto) => {
      pi = Math.max(0, Math.min(n - 1, i));
      slidesEl.dataset.active = String(pi);
      slidesEl.style.transform = `translateX(${-pi * 100}%)`;
      fitH();
      dots.forEach((d, k) => d.classList.toggle("on", k === pi));
      slidesEl.dispatchEvent(new CustomEvent("slidechange"));
      if (!auto) startAuto(); // manual nav restarts the auto countdown
    };
    const startAuto = () => {
      stopAuto();
      if (!opts.autoMs || n < 2) return;
      timer = setInterval(() => {
        if (document.hidden) return;
        const r = sliderEl.getBoundingClientRect();
        if (r.bottom < 0 || r.top > innerHeight) return; // off-screen: skip tick
        go((pi + 1) % n, true); // infinite wrap
      }, opts.autoMs);
    };
    const stopAuto = () => { if (timer) { clearInterval(timer); timer = null; } };
    document.addEventListener("visibilitychange", () => { if (document.hidden) stopAuto(); else startAuto(); });
    sliderEl.addEventListener("touchstart", (e) => { tx = e.touches[0].clientX; }, { passive: true });
    sliderEl.addEventListener("touchend", (e) => {
      const dx = e.changedTouches[0].clientX - tx;
      if (Math.abs(dx) > 40) go(pi + (dx < 0 ? 1 : -1));
    }, { passive: true });
    if (opts.advanceOnEnded) {
      slidesEl.querySelectorAll("video").forEach((v) => {
        v.addEventListener("ended", () => {
          const idx = [...slidesEl.children].findIndex((c) => c.contains(v));
          if (idx >= 0 && Number(slidesEl.dataset.active || 0) === idx) go((idx + 1) % n, true);
        });
      });
    }
    startAuto();
    fitH(); // box hugs the active slide (mixed photo ratios never stretch)
    slidesEl.querySelectorAll("img").forEach((im) => { if (!im.complete) im.addEventListener("load", fitH); });
    slidesEl.querySelectorAll("video").forEach((v) => { if (v.readyState < 1) v.addEventListener("loadedmetadata", fitH); });
    window.addEventListener("resize", fitH);
    return go;
  };
  initSlider($("projectSliderEl"), $("projectSlidesEl"), $("projectDotsEl"), "Photo", { autoMs: 3000 });
  initSlider($("dtiSliderEl"), $("dtiSlidesEl"), $("dtiDotsEl"), "DTI", { autoMs: 3000 });
  initSlider($("projectRizalSliderEl"), $("projectRizalSlidesEl"), $("projectRizalDotsEl"), "Photo", { autoMs: 3000 });
  initSlider($("projectVideoSliderEl"), $("projectVideoSlidesEl"), $("projectVideoDotsEl"), "Video", { advanceOnEnded: true });
  initSlider($("projectNewSliderEl"), $("projectNewSlidesEl"), $("projectNewDotsEl"), "Photo", { autoMs: 3000 });
  initSlider($("projectNewVideoSliderEl"), $("projectNewVideoSlidesEl"), $("projectNewVideoDotsEl"), "Video", { advanceOnEnded: true });
  log("ready. Company profile loaded.");
  refreshTrack();

  on("gotoQuoteBtn", () => gotoTab("quotePageEl"));
  on("gotoSupportBtn", () => gotoTab("supportPageEl"));

  on("saveConfigBtn", () => {
    cfg = saveConfig({
      supabaseUrl: ($("supabaseUrlInput")?.value || "").trim(),
      supabaseAnonKey: ($("supabaseKeyInput")?.value || "").trim(),
      livekitUrl: ($("livekitUrlInput")?.value || "").trim(),
      livekitTokenEndpoint: ($("tokenEndpointInput")?.value || "").trim() || "/api/livekit-token",
    });
    paint(); log("config saved in this browser."); refreshTrack();
  });
  on("testSupabaseBtn", async () => {
    try { await testSupabase(cfg); log("Supabase: reachable"); }
    catch (e) { log("Supabase: " + (e.message || e)); }
  });
  // Phone-bar push notifications (admin/dev only): one toggle per device.
  async function paintPushToggle() {
    const btn = $("pushToggleBtn"), st = $("pushStatusEl");
    if (!btn || !st) return;
    try {
      const { pushStatus } = await import("./push-client.js");
      const s = await pushStatus();
      if (s === "subscribed") { btn.textContent = "Disable push notifications"; st.textContent = "✅ Naka-on ang phone-bar alerts sa device na ito."; }
      else if (s === "denied") { btn.textContent = "Enable push notifications"; st.textContent = "⛔ Naka-block ang notifications — i-allow sa browser/phone settings."; }
      else if (s === "unsupported") { btn.textContent = "Enable push notifications"; st.textContent = "Hindi supported ng browser na ito (gumagana sa Chrome/Android; sa iPhone kailangan naka-Add to Home Screen)."; }
      else { btn.textContent = "Enable push notifications"; st.textContent = "Phone-bar alerts for new quotes/tickets (this device, admin only)."; }
    } catch {}
  }
  on("pushToggleBtn", async () => {
    const btn = $("pushToggleBtn"), st = $("pushStatusEl");
    log("push: tap received");
    try {
      const { pushStatus, pushEnable, pushDisable } = await import("./push-client.js");
      const s = await pushStatus();
      if (btn) btn.disabled = true;
      if (s === "subscribed") {
        await pushDisable();
        if (st) st.textContent = "Naka-off na ang push notifications sa device na ito.";
        log("push: unsubscribed this device.");
      } else {
        await pushEnable((m) => { if (st) st.textContent = m; });
        log("push: subscribed this device.");
      }
    } catch (e) {
      if (st) st.textContent = "Push failed: " + (e.message || e);
      log("push: " + (e.message || e));
    }
    finally { if (btn) btn.disabled = false; paintPushToggle(); }
  });
  paintPushToggle();
  on("pushTestBtn", async () => {
    const st = $("pushStatusEl");
    try {
      const { pushLocalTest } = await import("./push-client.js");
      await pushLocalTest();
      if (st) st.textContent = "Test notification ipinadala — tingnan ang notification bar.";
      log("push: local test shown.");
    } catch (e) {
      if (st) st.textContent = "Test failed: " + (e.message || e);
      log("push test: " + (e.message || e));
    }
  });
  on("pushImgTestBtn", async () => {
    const st = $("pushStatusEl");
    try {
      const { pushLocalImageTest, getActiveSwVersion } = await import("./push-client.js");
      const v = await getActiveSwVersion();
      log("push SW version: " + v + ".");
      await pushLocalImageTest();
      if (st) st.textContent = `Img test ipinadala (SW: ${v}) — i-expand ang notification, dapat may malaking picture.`;
      log("push: local img test shown.");
    } catch (e) {
      if (st) st.textContent = "Img test failed: " + (e.message || e);
      log("push img test: " + (e.message || e));
    }
  });
  on("pushServerTestBtn", async () => {
    const st = $("pushStatusEl"), btn = $("pushServerTestBtn");
    try {
      if (btn) btn.disabled = true;
      if (st) st.textContent = "Nagpapadala ng server test…";
      const { pushServerTest } = await import("./push-client.js");
      const j = await pushServerTest();
      if (st) st.textContent = `Server: ${j.sent} naipadala (subs: tingnan ang Vercel logs). Tingnan ang notification bar.`;
      log(`push: server test sent=${j.sent} pruned=${j.pruned || 0}.`);
    } catch (e) {
      if (st) st.textContent = "Server test failed: " + (e.message || e);
      log("push server test: " + (e.message || e));
    }
    finally { if (btn) btn.disabled = false; paintPushToggle(); }
  });

  // ---- Appliances dialog: 9-step pop-up (Cooling → … → Others) ----
  const qv = (id) => ($(id)?.value || "").trim();
  const AC_SIZES = ["0.75", "1", "1.5", "2.0", "2.5", "3.0", "4.0", "5.0"];
  const PUMP_SIZES = ["0.5", "0.75", "1", "1.5", "2", "3", "5"];
  const PRESSURE_SIZES = ["1", "1.5", "2", "2.5", "3"];
  // kind: rows (None/I have + unit rows) | count (None/I have + how many) | note (None/I have + note) | other (None/I have + name + unit rows)
  const APPL_CATS = [
    { id: "cooling", title: "Cooling", sub: "Aircon and refrigerator — usually the biggest daytime loads." },
    { id: "kitchen", title: "Kitchen", sub: "Rice cooker, induction, microwave, kettle, dispenser." },
    { id: "high", title: "High-Powered", sub: "Heavy loads — some may need to go directly to the grid side." },
    { id: "vent", title: "Ventilation", sub: "Fans that run many hours a day." },
    { id: "water", title: "Water Systems", sub: "Pumps, sized in HP." },
    { id: "ent", title: "Entertainment", sub: "TV and speakers." },
    { id: "clean", title: "Cleaning", sub: "Laundry and cleaning equipment." },
    { id: "light", title: "Lighting", sub: "How many lights do you have?" },
    { id: "others", title: "Other Appliances", sub: "Anything not listed — add it here with size and hours." },
  ];
  const APPL_DEFS = [
    // 1 Cooling
    { key: "ac", cats: ["cooling"], label: "Air conditioner", kind: "rows", size: "preset", sizes: AC_SIZES, unit: "HP" },
    { key: "fridge", cats: ["cooling"], label: "Refrigerator", kind: "simple", plural: "refrigerators" },
    // 2 Kitchen (radio None/I have → rows + Add more)
    { key: "ricecooker", cats: ["kitchen"], label: "Rice cooker", kind: "simple", plural: "rice cookers" },
    { key: "cooker", cats: ["kitchen"], label: "Induction cooker", kind: "simple", plural: "induction cookers" },
    { key: "microwave", cats: ["kitchen"], label: "Microwave", kind: "simple", plural: "microwaves" },
    { key: "kettle", cats: ["kitchen", "high"], label: "Electric kettle", kind: "simple", plural: "electric kettles" },
    { key: "dispenser", cats: ["kitchen"], label: "Water dispenser", kind: "simple", plural: "water dispensers" },
    { key: "kitchen_other", cats: ["kitchen"], label: "Others", kind: "other", size: "number", unit: "both" },
    // 3 High-powered (radio; notes show when I have)
    { key: "evcharger", cats: ["high"], label: "EV Charger", kind: "rows", size: "number", unit: "both", ph: "7000", note: "Note: EV chargers draw very high power — tell us your charger rating and usual charging hours so we can plan whether it stays on solar or goes directly to the grid side." },
    { key: "shower", cats: ["high"], label: "Shower heater", kind: "simple", plural: "shower heaters", note: "Note: Electric shower heaters draw very high power while in use — we will separate it in the solar system: it goes directly to the grid side." },
    { key: "oven", cats: ["high"], label: "Oven", kind: "simple", plural: "ovens" },
    { key: "heater", cats: ["high"], label: "Water heater", kind: "note", note: "Note: Water heaters draw very high power — we will separate it in the solar system: it goes directly to the grid side." },
    { key: "high_other", cats: ["high"], label: "Others", kind: "other", size: "number", unit: "both" },
    // 4 Ventilation
    { key: "ceilingfan", cats: ["vent"], label: "Standard fan", kind: "simple", plural: "standard fans" },
    { key: "indfan", cats: ["vent"], label: "Industrial fan", kind: "simple", plural: "industrial fans" },
    // 5 Water systems (HP dropdown per unit)
    { key: "pump", cats: ["water"], label: "Water pump", kind: "rows", size: "preset", sizes: PUMP_SIZES, unit: "HP" },
    { key: "booster", cats: ["water"], label: "Booster pump", kind: "rows", size: "preset", sizes: PUMP_SIZES, unit: "HP" },
    // 6 Entertainment
    { key: "tv", cats: ["ent"], label: "TV", kind: "simple", plural: "TVs" },
    { key: "speakers", cats: ["ent"], label: "Speaker", kind: "simple", plural: "speakers" },
    // 7 Cleaning
    { key: "washer", cats: ["clean"], label: "Washing machine", kind: "simple", plural: "washing machines" },
    { key: "autowasher", cats: ["clean"], label: "Automatic washing machine", kind: "simple", plural: "automatic washing machines" },
    { key: "dryer", cats: ["clean"], label: "Dryer", kind: "simple", plural: "dryers" },
    { key: "vacuum", cats: ["clean"], label: "Vacuum", kind: "rows", size: "number", unit: "both", ph: "1200" },
    { key: "steam", cats: ["clean"], label: "Steam cleaner", kind: "simple", plural: "steam cleaners" },
    { key: "pressure", cats: ["clean"], label: "Pressure washer", kind: "rows", size: "preset", sizes: PRESSURE_SIZES, unit: "HP" },
    { key: "clean_other", cats: ["clean"], label: "Others", kind: "other", size: "number", unit: "both" },
    // 8 Lighting
    { key: "stdlights", cats: ["light"], label: "Standard lights", kind: "count", plural: "lights" },
    { key: "light_other", cats: ["light"], label: "Others", kind: "other", size: "number", unit: "both" },
  ];
  function freshApplState() { return { items: {}, customs: [] }; }
  let applState = freshApplState();
  let applStep = 0;
  function applItem(key) {
    return applState.items[key] || (applState.items[key] = { have: false, units: [], count: 0, name: "", hours: "" });
  }
  function applDef(key) { return APPL_DEFS.find((d) => d.key === key); }
  function blankUnit(def) { return { v: "", u: def.unit === "HP" ? "HP" : "W", h: "" }; }
  function collectLoads() {
    const out = {};
    for (const def of APPL_DEFS) {
      const s = applState.items[def.key];
      const have = !!(s && s.have);
      if (def.kind === "note") { out[def.key] = { has: have }; continue; }
      if (def.kind === "simple") { const sunits = ((s && s.units) || []).filter((u) => u && u.h).map((u) => ({ h: u.h })); out[def.key] = { has: have, count: sunits.length, units: sunits }; continue; }
      if (def.kind === "count") { out[def.key] = { has: have, count: (s && s.count) || 0 }; continue; }
      if (def.kind === "other") {
        const name = ((s && s.name) || "").trim();
        const units = ((s && s.units) || []).filter((u) => u && u.v);
        out[def.key] = { has: have && !!name, name, units };
        continue;
      }
      const units = ((s && s.units) || []).filter((u) => u && u.v);
      out[def.key] = { has: have, count: units.length, units };
    }
    out.custom = (applState.customs || [])
      .map((c) => ({ name: (c.name || "").trim(), qty: Math.max(1, Math.min(20, c.qty || 1)), v: (c.v || "").trim(), u: c.u || "W", h: c.h || "" }))
      .filter((c) => c.name || c.v);
    return out;
  }
  function applSelectedCount(loads) {
    let n = 0;
    for (const def of APPL_DEFS) {
      const it = loads[def.key];
      if (!it || !it.has) continue;
      if (def.kind === "note") { n++; continue; }
      if (def.kind === "simple") { if (((it.units || []).length || it.count) > 0) n++; continue; }
      if (def.kind === "count") { if (it.count > 0) n++; continue; }
      if ((it.units || []).length) n++;
    }
    n += (loads.custom || []).length;
    return n;
  }
  // Step 3 summary: compact list + button that opens the dialog.
  function renderLoads() {
    const ctn = $("qLoadsCtn"); if (!ctn) return;
    const loads = collectLoads();
    const n = applSelectedCount(loads);
    ctn.innerHTML = `<button type="button" class="applopen" id="applOpenBtn">${n ? `🛠 ${n} appliance${n > 1 ? "s" : ""} selected — tap to edit` : "🛠 Select appliances — tap to start"}</button>`
      + (n ? `<div class="tdet" id="applSummaryEl">${formatLoads(loads)}</div>`
        : `<p class="hint">9 quick steps: Cooling → Kitchen → High-Powered → Ventilation → Water → Entertainment → Cleaning → Lighting → Others. Sizes plus hours per day — it helps us size your system right.</p>`);
    $("applOpenBtn")?.addEventListener("click", openApplDialog);
  }
  function applUnitHTML(def, i, u) {
    const size = def.size === "preset"
      ? `<select class="sz" data-uv="${def.key}" data-ui="${i}" aria-label="${esc(def.label)} size"><option value="">Select HP</option>${def.sizes.map((z) => `<option value="${z}"${u.v === z ? " selected" : ""}>${z} HP</option>`).join("")}</select>`
      : `<input class="sz" type="number" min="0" step="any" inputmode="decimal" data-uv="${def.key}" data-ui="${i}" value="${esc(u.v || "")}" placeholder="${def.unit === "HP" ? "HP" : "Watts"}${def.ph ? ", e.g. " + def.ph : ""}" aria-label="${esc(def.label)} size" />`;
    const unit = def.unit === "both"
      ? `<select class="un" data-uu="${def.key}" data-ui="${i}" aria-label="Unit"><option value="W"${u.u !== "HP" ? " selected" : ""}>W</option><option value="HP"${u.u === "HP" ? " selected" : ""}>HP</option></select>`
      : "";
    return `<div class="arow"><span class="anum">#${i + 1}</span>${size}${unit}<input class="hr" type="number" min="0" max="24" step="any" inputmode="decimal" data-uh="${def.key}" data-ui="${i}" value="${esc(u.h || "")}" placeholder="hrs/day" aria-label="Hours used per day" /><button type="button" class="rx" data-adel="${def.key}" data-ui="${i}" aria-label="Remove">✕</button></div>`;
  }
  function applItemHTML(def) {
    const s = applItem(def.key);
    const seg = `<div class="aseg" role="radiogroup" aria-label="${esc(def.label)}"><label class="${!s.have ? "on" : ""}"><input type="radio" name="a_${def.key}" value="no"${!s.have ? " checked" : ""} /> None</label><label class="${s.have ? "on" : ""}"><input type="radio" name="a_${def.key}" value="yes"${s.have ? " checked" : ""} /> I have</label></div>`;
    let inner = "";
    if (s.have) {
      if (def.note) inner += `<p class="hint">${esc(def.note)}</p>`;
      if (def.kind === "other") inner += `<label class="fld">Please specify<input type="text" data-aname="${def.key}" value="${esc(s.name || "")}" placeholder="e.g. Air fryer" aria-label="${esc(def.label)} name" /></label>`;
      if (def.kind === "simple") {
        if (!s.units.length) s.units.push({ h: "" });
        inner += `<div data-srows="${def.key}">` + s.units.map((u, i) => u.h
          ? `<div class="arow"><span class="anum">#${i + 1}</span><span class="sz achip">${esc(u.h)} hrs/day</span><button type="button" class="rx" data-sdel="${def.key}" data-ui="${i}" aria-label="Remove">✕</button></div>`
          : `<div class="arow"><span class="anum">#${i + 1}</span><input class="sz" type="number" min="0" max="24" step="any" inputmode="decimal" data-sh="${def.key}" data-ui="${i}" value="" placeholder="hrs/day" aria-label="Hours used per day" /><button type="button" class="rx" data-sdel="${def.key}" data-ui="${i}" aria-label="Remove">✕</button></div>`
        ).join("") + `</div>`;
        if (s.units.some((u) => u.h)) inner += `<button type="button" class="aadd" data-sadd="${def.key}">+ Add more</button>`;
      }
      if (def.kind === "count") inner += `<label class="fld">How many ${esc(def.plural || "units")}<input type="number" data-acount="${def.key}" value="${s.count || ""}" min="1" max="100" inputmode="numeric" placeholder="e.g. 10" aria-label="${esc(def.label)} count" /></label>`;
      if (def.kind === "rows" || def.kind === "other") {
        inner += `<div data-arows="${def.key}">` + s.units.map((u, i) => applUnitHTML(def, i, u)).join("") + `</div>`
          + `<button type="button" class="aadd" data-aadd="${def.key}">+ Add${s.units.length ? " more" : ""}</button>`;
      }
    }
    return `<div class="aitem" data-aitem="${def.key}"><div class="alabel">${esc(def.label)}</div>${seg}${inner}</div>`;
  }
  function applCustomHTML() {
    const rows = applState.customs.map((c, i) => `
      <div class="acustom" data-acustom="${i}">
        <div class="arow"><input class="sz" type="text" data-cname="${i}" value="${esc(c.name || "")}" placeholder="Appliance, e.g. Air fryer" aria-label="Custom appliance name" /><input class="un" type="number" data-cqty="${i}" value="${esc(String(c.qty || 1))}" min="1" max="20" inputmode="numeric" aria-label="Quantity" /><button type="button" class="rx" data-cdel="${i}" aria-label="Remove appliance">✕</button></div>
        <div class="arow"><input class="sz" type="number" min="0" step="any" inputmode="decimal" data-cval="${i}" value="${esc(c.v || "")}" placeholder="HP or watts, e.g. 150" aria-label="HP or wattage value" /><select class="un" data-cunit="${i}" aria-label="Unit"><option value="W"${c.u !== "HP" ? " selected" : ""}>W</option><option value="HP"${c.u === "HP" ? " selected" : ""}>HP</option></select><input class="hr" type="number" min="0" max="24" step="any" inputmode="decimal" data-chrs="${i}" value="${esc(c.h || "")}" placeholder="hrs/day" aria-label="Hours used per day" /></div>
      </div>`).join("");
    return `<div class="aitem"><div class="alabel">Custom appliances</div>${rows}<button type="button" class="aadd" data-cadd="1">+ Add appliance</button></div>`;
  }
  function renderAppl() {
    const cat = APPL_CATS[applStep];
    const stepEl = $("applStepEl");
    if (stepEl) stepEl.textContent = `Step ${applStep + 1} of ${APPL_CATS.length} · ${cat.title}`;
    const segs = $("applStepsEl");
    if (segs) segs.innerHTML = APPL_CATS.map((c, i) => `<button type="button" data-astep="${i}" class="${i < applStep ? "done" : ""}${i === applStep ? " cur" : ""}" aria-label="${esc(c.title)}" role="tab" aria-selected="${i === applStep}"></button>`).join("");
    const body = $("applBodyEl");
    if (body) {
      const defs = APPL_DEFS.filter((d) => (d.cats || []).includes(cat.id));
      body.innerHTML = `<p class="hint">${esc(cat.sub)}</p>` + defs.map(applItemHTML).join("") + (cat.id === "others" ? applCustomHTML() : "");
    }
    const nx = $("applNextBtn");
    if (nx) nx.textContent = applStep === APPL_CATS.length - 1 ? "Done ✓" : "Next ›";
    const bk = $("applBackBtn");
    if (bk) bk.style.visibility = applStep === 0 ? "hidden" : "";
  }
  function openApplDialog() {
    renderAppl();
    const d = $("applDialogEl"); if (d) d.hidden = false;
  }
  function closeApplDialog() {
    const d = $("applDialogEl"); if (d) d.hidden = true;
    renderLoads();
  }
  function resetAppliances() {
    applState = freshApplState(); applStep = 0;
    renderLoads();
  }
  // Live state updates (no re-render while typing, so focus is never lost).
  // Structural changes (None/I have, Add/Remove) re-render the step.
  function applChanged(e) {
    const t = e.target;
    if (t.matches('input[type="radio"][name^="a_"]')) {
      const key = t.name.slice(2), have = t.value === "yes";
      const s = applItem(key), def = applDef(key);
      if (!def || s.have === have) return;
      s.have = have;
      if (have && (def.kind === "rows" || def.kind === "other" || def.kind === "simple") && !s.units.length) s.units.push(def.kind === "simple" ? { h: "" } : blankUnit(def));
      renderAppl();
      return;
    }
    if (t.matches("[data-uv]")) { const s = applItem(t.dataset.uv); const u = s.units[+t.dataset.ui]; if (u) u.v = t.value.trim(); return; }
    if (t.matches("[data-uu]")) { const s = applItem(t.dataset.uu); const u = s.units[+t.dataset.ui]; if (u) u.u = t.value; return; }
    if (t.matches("[data-uh]")) { const s = applItem(t.dataset.uh); const u = s.units[+t.dataset.ui]; if (u) u.h = t.value.trim(); return; }
    if (t.matches("[data-aname]")) { applItem(t.dataset.aname).name = t.value; return; }
    if (t.matches("[data-acount]")) { applItem(t.dataset.acount).count = Math.max(0, Math.min(100, parseInt(t.value, 10) || 0)); return; }
    if (t.matches("[data-sh]")) { const s = applItem(t.dataset.sh); const u = s.units[+t.dataset.ui]; if (u) u.h = t.value.trim(); return; }
    if (t.matches("[data-cname]")) { const c = applState.customs[+t.dataset.cname]; if (c) c.name = t.value; return; }
    if (t.matches("[data-cqty]")) { const c = applState.customs[+t.dataset.cqty]; if (c) c.qty = Math.max(1, Math.min(20, parseInt(t.value, 10) || 1)); return; }
    if (t.matches("[data-cval]")) { const c = applState.customs[+t.dataset.cval]; if (c) c.v = t.value.trim(); return; }
    if (t.matches("[data-cunit]")) { const c = applState.customs[+t.dataset.cunit]; if (c) c.u = t.value; return; }
    if (t.matches("[data-chrs]")) { const c = applState.customs[+t.dataset.chrs]; if (c) c.h = t.value.trim(); return; }
  }
  function applClicked(e) {
    const add = e.target.closest("[data-aadd]");
    if (add) {
      const def = applDef(add.dataset.aadd); if (!def) return;
      const s = applItem(def.key); s.units.push(blankUnit(def)); s.have = true;
      renderAppl();
      const box = document.querySelector(`[data-arows="${def.key}"]`);
      box?.lastElementChild?.querySelector(".sz")?.focus();
      return;
    }
    const del = e.target.closest("[data-adel]");
    if (del) {
      const s = applItem(del.dataset.adel);
      s.units.splice(+del.dataset.ui, 1);
      renderAppl();
      return;
    }
    const cadd = e.target.closest("[data-cadd]");
    if (cadd) {
      applState.customs.push({ name: "", qty: 1, v: "", u: "W", h: "" });
      renderAppl();
      const rows = document.querySelectorAll("#applBodyEl [data-acustom]");
      rows[rows.length - 1]?.querySelector("[data-cname]")?.focus();
      return;
    }
    const cdel = e.target.closest("[data-cdel]");
    if (cdel) { applState.customs.splice(+cdel.dataset.cdel, 1); renderAppl(); return; }
    const sadd = e.target.closest("[data-sadd]");
    if (sadd) {
      const s = applItem(sadd.dataset.sadd);
      if (!s.units.some((u) => !u.h)) s.units.push({ h: "" });
      renderAppl();
      const box = document.querySelector(`[data-srows="${sadd.dataset.sadd}"]`);
      box?.querySelector(".arow:last-child [data-sh]")?.focus();
      return;
    }
    const sdel = e.target.closest("[data-sdel]");
    if (sdel) {
      const s = applItem(sdel.dataset.sdel);
      s.units.splice(+sdel.dataset.ui, 1);
      if (!s.units.length) s.units.push({ h: "" });
      renderAppl();
      return;
    }
    const st = e.target.closest("[data-astep]");
    if (st) {
      applStep = Math.max(0, Math.min(APPL_CATS.length - 1, +st.dataset.astep));
      renderAppl();
      document.querySelector("#applDialogEl .certcard")?.scrollTo(0, 0);
    }
  }
  renderLoads();
  function applCommit(key) {
    const s = applItem(key);
    const last = s.units[s.units.length - 1];
    if (!last || !last.h) return; // empty input — nothing to commit yet
    s.units.push({ h: "" });
    renderAppl();
    const box = document.querySelector(`[data-srows="${key}"]`);
    box?.lastElementChild?.querySelector("[data-sh]")?.focus();
  }
  function applKeydown(e) {
    if (e.key !== "Enter") return;
    const t = e.target.closest?.("[data-sh]");
    if (!t) return;
    e.preventDefault();
    applCommit(t.dataset.sh);
  }
  $("applDialogEl")?.addEventListener("change", applChanged);
  $("applDialogEl")?.addEventListener("input", applChanged);
  $("applDialogEl")?.addEventListener("click", applClicked);
  $("applDialogEl")?.addEventListener("keydown", applKeydown);
  on("applCloseBtn", closeApplDialog);
  on("applBackBtn", () => { if (applStep > 0) { applStep--; renderAppl(); } });
  on("applNextBtn", () => { if (applStep < APPL_CATS.length - 1) { applStep++; renderAppl(); } else closeApplDialog(); });
  $("qFloors")?.addEventListener("change", () => {
    const w = $("qFloorsOtherWrap"); if (w) w.hidden = $("qFloors")?.value !== "Other";
  });
  // ---- Quote multi-step wizard: 1 Personal → 2 Property & bill →
  // 3 Appliances → 4 Review. One step visible at a time; pills + Back/Next
  // navigate freely, but leaving step 1 requires name + mobile. Step 4
  // renders a read-only summary from the same object the submit sends.
  let quoteStep = 1;
  function collectQuoteForm() {
    return {
      fullName: qv("qFullName"), mobile: qv("qMobile"), email: qv("qEmail"),
      address: { city: qv("qCity"), municipality: qv("qMunicipality"), barangay: qv("qBarangay"), street: qv("qStreet") },
      billAmount: qv("qBillAmount"),
      billFile: $("qBillFile")?.files?.[0]?.name || "",
      propertyType: $("qProperty")?.value || "Residential",
      usage: $("qUsage")?.value || "Daytime",
      phase: $("qPhase")?.value || "Single-phase",
      floors: $("qFloors")?.value || "1-storey",
      floorsOther: qv("qFloorsOther"),
      loads: collectLoads(),
    };
  }
  function quoteReviewHTML(f) {
    const kv = (k, v) => `<div class="kv"><b>${k}</b><span>${v}</span></div>`;
    const a = f.address || {};
    const addr = [a.street, a.barangay, a.municipality, a.city].filter(Boolean).join(", ") || "—";
    const fl = f.floors === "Other" && f.floorsOther ? f.floorsOther : (f.floors || "—");
    return kv("Name", esc(f.fullName || "—"))
      + kv("Contact", esc([f.mobile, f.email].filter(Boolean).join(" / ") || "—"))
      + kv("Address", esc(addr))
      + kv("Property", esc(f.propertyType || "—"))
      + kv("Usage", esc(f.usage || "—"))
      + kv("Electrical", esc(f.phase || "—"))
      + kv("Floors", esc(fl))
      + kv("Monthly bill", esc(f.billAmount ? "₱" + f.billAmount : "—") + (f.billFile ? ` (${esc(f.billFile)})` : ""))
      + `<div class="kv"><b>Appliances</b><span></span></div>` + formatLoads(f.loads);
  }
  function renderQuoteReview() {
    const el = $("qReviewEl"); if (!el) return;
    try { el.innerHTML = quoteReviewHTML(collectQuoteForm()); }
    catch { el.textContent = "Could not build the review — please go Back and check your entries."; }
  }
  function showQuoteStep(n) {
    quoteStep = Math.max(1, Math.min(4, n));
    for (let i = 1; i <= 4; i++) {
      const s = $("qStep" + i + "El"); if (s) s.hidden = i !== quoteStep;
    }
    document.querySelectorAll("#quoteForm .qpill").forEach((p) => {
      const k = Number(p.dataset.qgoto);
      p.classList.toggle("on", k === quoteStep);
      p.classList.toggle("done", k < quoteStep);
      p.setAttribute("aria-selected", String(k === quoteStep));
    });
    if (quoteStep === 4) renderQuoteReview();
  }
  // Strict step validation: hindi makaka-next (o makakatalon sa pill) kapag
  // may kulang — step 1 = name + mobile, step 2 = buong address + (bill
  // amount o bill file, alinman). Step 3 (appliances) optional kaya laging
  // pasado. Kapag submit na kulang, automatic na lilipat sa step ng unang
  // blank field at ifo-focus ito.
  function quoteMissingStep1() {
    const bad = [];
    if (!qv("qFullName")) bad.push("qFullName");
    if (!qv("qMobile")) bad.push("qMobile");
    return bad;
  }
  function quoteMissingStep2() {
    const bad = [];
    for (const id of ["qCity", "qMunicipality", "qBarangay", "qStreet"]) if (!qv(id)) bad.push(id);
    const hasBill = !!(qv("qBillAmount") || $("qBillFile")?.files?.[0]);
    if (!hasBill) bad.push("qBillAmount"); // either/or: dito ifo-focus pag bill lang ang kulang
    return { bad, hasBill };
  }
  function quoteFirstBad(target) {
    if (quoteMissingStep1().length) return 1;
    if (target > 2 && quoteMissingStep2().bad.length) return 2;
    return 0;
  }
  function quoteShowBillErr(on) {
    const e = $("qBillErr"); if (e) e.style.display = on ? "block" : "";
  }
  function quoteFlagStep(n) {
    // Fully JS-driven (no reportValidity): the browser's native validation
    // also checks required fields inside HIDDEN steps and silently blocks the
    // submit before our handler runs — so error display + focus are manual.
    const flagIds = (ids) => {
      for (const id of ids) {
        const f = $(id), err = f?.closest?.(".fld")?.querySelector(".error-msg");
        if (err) err.style.display = qv(id) ? "" : "block";
      }
    };
    const focusFirst = (ids) => {
      const el = ids.length ? $(ids[0]) : null;
      if (el) { try { el.focus(); el.scrollIntoView({ block: "center" }); } catch {} }
    };
    showQuoteStep(n);
    if (n === 2) {
      const { bad, hasBill } = quoteMissingStep2();
      quoteShowBillErr(!hasBill);
      flagIds(["qCity", "qMunicipality", "qBarangay", "qStreet"]);
      focusFirst(bad);
      log("quote: kumpletuhin muna ang address at bill (amount o file) bago mag-next.");
    } else {
      const m = quoteMissingStep1();
      flagIds(["qFullName", "qMobile"]);
      focusFirst(m);
      log("quote: fill full name and mobile number first.");
    }
  }
  function quoteGoto(n) {
    n = Math.max(1, Math.min(4, n));
    if (n > quoteStep) {
      const bad = quoteFirstBad(n);
      if (bad) {
        const missing = bad === 1 ? quoteMissingStep1() : quoteMissingStep2().bad;
        log("quote: next blocked — kulang sa step " + bad + " (" + missing.join(", ") + ").");
        quoteFlagStep(bad); return;
      }
    }
    quoteShowBillErr(false);
    // Clear any manual step-2 error spans on successful navigation.
    document.querySelectorAll("#qStep2El .error-msg").forEach((e) => { e.style.display = ""; });
    showQuoteStep(n);
  }
  $("qBillFile")?.addEventListener("change", () => {
    quoteShowBillErr(false);
    const f = $("qBillFile").files?.[0];
    const el = $("qBillPreviewEl");
    if (el) el.textContent = f ? `Chosen: ${f.name} (${Math.round(f.size / 1024)} KB)` : "No file chosen. Either the amount or a file helps us size your system.";
  });

  $("qBillAmount")?.addEventListener("input", () => quoteShowBillErr(false));
  // Clear manual error spans as the user types (strict wizard validation).
  for (const id of ["qFullName", "qMobile", "qCity", "qMunicipality", "qBarangay", "qStreet"]) {
    $(id)?.addEventListener("input", () => {
      const err = $(id)?.closest?.(".fld")?.querySelector(".error-msg");
      if (err) err.style.display = "";
    });
  }
  async function uploadBillFile(file) {
    if (!cfg.supabaseUrl || !cfg.supabaseAnonKey) return null;
    try {
      const { getSupabase } = await import("./supabase-client.js");
      const sb = await getSupabase(cfg);
      const isPdf = /pdf/i.test(file.type) || /\.pdf$/i.test(file.name);
      const blob = isPdf ? file : await (await fetch(await compressPhoto(file))).blob();
      const ext = isPdf ? "pdf" : "jpg";
      const path = `bill-${Date.now()}-${Math.random().toString(36).slice(2, 8)}.${ext}`;
      const { error } = await sb.storage.from("ticket-photos").upload(path, blob, { contentType: isPdf ? "application/pdf" : "image/jpeg" });
      if (error) return null;
      const { data } = sb.storage.from("ticket-photos").getPublicUrl(path);
      return data?.publicUrl || null;
    } catch { return null; }
  }

  const quoteForm = $("quoteForm");
  if (quoteForm) quoteForm.addEventListener("click", (e) => {
    const g = e.target.closest?.("[data-qgoto]");
    if (g) { quoteGoto(Number(g.dataset.qgoto)); return; }
    const nb = e.target.closest?.("[data-qnav]");
    if (nb) quoteGoto(quoteStep + (nb.dataset.qnav === "next" ? 1 : -1));
  });
  if (quoteForm) quoteForm.addEventListener("submit", async (e) => {
    e.preventDefault();
    log("quote: submit tapped.");
    // Full validation: kulang sa step 1 o 2 → automatic na lilipat sa step
    // ng unang blank field at ifo-focus ito (kahit Enter submission pa).
    const m1 = quoteMissingStep1();
    if (m1.length) { log("quote: kulang sa step 1 — " + m1.join(", ") + "."); quoteFlagStep(1); return; }
    const st2 = quoteMissingStep2();
    if (st2.bad.length) { log("quote: kulang sa step 2 — " + st2.bad.join(", ") + "."); quoteFlagStep(2); return; }
    quoteShowBillErr(false);
    const btn = $("quoteSubmitBtn");
    // Modern non-cancelable submit progress: staged bar until fully submitted
    // (same dialog style as the support ticket submit).
    const uplov = document.createElement("div");
    uplov.className = "uplov";
    uplov.innerHTML = `<div class="uplcard"><h3>📤 Submitting request…</h3><p>Please keep the app open.</p><div class="upltrack"><div class="uplfill"></div></div><div class="uplstage"></div><div class="uplwarn">Do not close or go back until it finishes.</div></div>`;
    const uplfill = uplov.querySelector(".uplfill"), uplstage = uplov.querySelector(".uplstage");
    const uplSet = (pct, label) => { if (uplfill) uplfill.style.width = pct + "%"; if (uplstage) uplstage.textContent = label || ""; };
    document.body.appendChild(uplov);
    uplSet(8, "Preparing…");
    try {
      if (btn) btn.disabled = true;
      if ($("quoteNoteEl")) $("quoteNoteEl").textContent = "Sending…";
      const billFile = $("qBillFile")?.files?.[0] || null;
      uplSet(20, billFile ? "Uploading bill file…" : "No bill file to upload…");
      const billUrl = billFile ? await uploadBillFile(billFile) : null;
      uplSet(55, "Bill file done.");
      const form = collectQuoteForm();
      form.billUrl = billUrl || "";
      const email = form.email ? ` / ${form.email}` : "";
      let ownerEmail = form.email || null;
      try {
        const { getSupabase: gsq } = await import("./supabase-client.js");
        ownerEmail = (await (await gsq(cfg)).auth.getSession()).data?.session?.user?.email || form.email || null;
      } catch {}
      const row = {
        name: form.fullName,
        contact: `${form.mobile}${email}`,
        service: form.propertyType,
        details: JSON.stringify(form),
        budget: form.billAmount,
        owner_email: ownerEmail,
      };
      uplSet(82, "Saving your request…");
      const saved = await saveQuote(cfg, row);
      uplSet(100, "Submitted!");
      if ($("quoteNoteEl")) $("quoteNoteEl").textContent = `Request ${saved.id} received${billUrl ? " with bill file" : ""}. We will reply within 24 hours.`;
      log(`quote ${saved.id} saved (${saved.where}${billUrl ? ", bill uploaded" : ""}).`);
      // Bill file rides along in the push only when it's an actual image
      // (PDFs can't render as notification pictures).
      const billImg = (/^image\//i.test(billFile?.type || "") && /^https?:\/\//i.test(billUrl || "")) ? billUrl : "";
      log(`push quote img: ${billImg ? "yes" : "no"}.`);
      if (billImg) checkPhotoPublic(billImg);
      notifyPushServer("quote", "📋 Bagong quote request", `${form.fullName} · ${form.mobile}${form.email ? " · " + form.email : ""}`, billImg);
      quoteForm.reset();
      resetAppliances();
      quoteShowBillErr(false);
      document.querySelectorAll("#quoteForm .error-msg").forEach((e) => { e.style.display = ""; });
      showQuoteStep(1);
      const fw = $("qFloorsOtherWrap"); if (fw) fw.hidden = true;
      const bp = $("qBillPreviewEl"); if (bp) bp.textContent = "No file chosen. Either the amount or a file helps us size your system.";
      refreshTrack();
    } catch (e2) { log("quote: " + (e2.message || e2)); if ($("quoteNoteEl")) $("quoteNoteEl").textContent = "Submit failed: " + (e2.message || e2); }
    finally { uplov.remove(); if (btn) btn.disabled = false; }
  });

  // Client warranties appear automatically in the Track tab (My warranties) —
  // no manual serial check. The remaining time ticks live via data-exp spans.
  on("certCancelBtn", () => closeCertDialog());
  on("certDialogEl", (e) => { if (e.target && e.target.id === "certDialogEl") closeCertDialog(); });
  on("certAddRowBtn", () => certAddRow(null));
  if ($("certRowsEl")) {
    $("certRowsEl").addEventListener("input", refreshCertLive);
    $("certRowsEl").addEventListener("click", (e) => {
      const rm = e.target.closest?.("[data-certremove]");
      if (!rm) return;
      const box = $("certRowsEl");
      if (box.querySelectorAll(".certrow").length <= 1) {
        // Keep at least one row: just clear it.
        const r = box.querySelector(".certrow");
        r.querySelectorAll("input").forEach((i) => { i.value = i.type === "number" ? 0 : ""; });
      } else rm.closest(".certrow").remove();
      refreshCertLive();
    });
  }
  if ($("certPresetsEl")) $("certPresetsEl").addEventListener("click", (e) => {
    const b = e.target.closest?.("[data-certpreset]");
    if (!b) return;
    const p = CERT_PRESETS[b.dataset.certpreset];
    if (!p) return;
    certAddRow(p); // preset = one tap adds a prefilled product row
  });
  on("certSaveBtn", async () => {
    const note = $("certNoteEl"), btn = $("certSaveBtn");
    if (!certEmail) return;
    // Fully empty rows are ignored; the rest must be complete.
    const rows = certRows().filter((r) => r.serial || r.product || r.years || r.months || r.weeks || r.days);
    if (!rows.length) { if (note) note.textContent = "Add at least one product with serial and warranty length."; return; }
    const seen = new Set();
    for (let i = 0; i < rows.length; i++) {
      const r = rows[i], label = `Product #${i + 1}`;
      if (!r.serial) { if (note) note.textContent = `${label}: type a custom serial number.`; try { r.el.querySelector(".cSerial").focus(); } catch {} return; }
      if (!r.product) { if (note) note.textContent = `${label}: type the product or service.`; try { r.el.querySelector(".cProduct").focus(); } catch {} return; }
      if (!r.years && !r.months && !r.weeks && !r.days) { if (note) note.textContent = `${label}: enter a warranty length.`; return; }
      if (seen.has(r.serial)) { if (note) note.textContent = `${label}: duplicate serial ${r.serial}.`; return; }
      seen.add(r.serial);
    }
    const startAt = new Date();
    const payload = rows.map((r) => {
      const expiresAt = warrantyExpiry(startAt, r);
      return { serial: r.serial, client_email: certEmail, product: r.product, years: r.years, months: r.months, weeks: r.weeks, days: r.days, start_at: startAt.toISOString(), expires_at: expiresAt.toISOString() };
    });
    try {
      if (btn) btn.disabled = true;
      if (note) note.textContent = `Saving ${payload.length} warrant${payload.length > 1 ? "ies" : "y"}…`;
      const { getSupabase } = await import("./supabase-client.js");
      const sb = await getSupabase(cfg);
      for (const row of payload) {
        const { error } = await sb.from("warranties").upsert(row, { onConflict: "serial" });
        if (error) throw error;
      }
      const { error: cErr, data: cData } = await sb.from("clients").update({ is_certified: true, certified_at: new Date().toISOString() }).eq("email", certEmail).select("email");
      if (cErr) throw cErr;
      if (!cData?.length) throw new Error("blocked by database policy — run the setup SQL.");
      payload.forEach(localWarranties.write);
      log(`ledger: ${certEmail} certified + ${payload.length} warranties (${payload.map((r) => r.serial).join(", ")}).`);
      closeCertDialog();
      refreshLedgerSections(true);
    } catch (err) {
      if (note) note.textContent = "Save failed: " + (err.message || err);
      log("ledger cert: " + (err.message || err));
      if (btn) btn.disabled = false;
    }
  });
  on("myWarrantiesRefreshBtn", withRefreshBar(refreshMyWarranties));

  const supportForm = $("supportForm");
  if (supportForm) supportForm.addEventListener("submit", async (e) => {
    e.preventDefault();
    // Certified-client gate: login required, and only certified clients (or developers) can file reports.
    let gateEmail = null;
    try {
      const { getSupabase: gsGate } = await import("./supabase-client.js");
      const sbGate = await gsGate(cfg);
      const { data: { session: gateSession } } = await sbGate.auth.getSession();
      if (!gateSession?.user) {
        if ($("supportNoteEl")) $("supportNoteEl").textContent = "Please log in with your account first (Profile tab). Only logged-in clients can report issues.";
        return;
      }
      gateEmail = gateSession.user.email;
      if (!isDeveloper(gateSession.user)) {
        let certRow = null, certErr = null;
        try {
          const r = await sbGate.from("clients").select("is_certified").eq("email", gateSession.user.email).single();
          certRow = r.data; certErr = r.error;
        } catch (ce) { certErr = ce; }
        if (certErr && certErr.code !== "PGRST116") {
          if ($("supportNoteEl")) $("supportNoteEl").textContent = "Account verification is unavailable right now — please try again later.";
          return;
        }
        if (!certRow?.is_certified) {
          if ($("supportNoteEl")) $("supportNoteEl").textContent = "Only certified/verified clients can report issues. Your account is not yet certified — please contact DNA-RJ2 after your installation.";
          return;
        }
      }
    } catch (ge) {
      if ($("supportNoteEl")) $("supportNoteEl").textContent = "Account check failed — please try again.";
      return;
    }
    const row = {
      name: ($("supportNameInput")?.value || "").trim(),
      contact: ($("supportContactInput")?.value || "").trim(),
      serial: ($("supportSerialInput")?.value || "").trim(),
      issue: ($("supportIssueInput")?.value || "").trim(),
      owner_email: gateEmail, // stamped: links this ticket to the client on any device
    };
    if (!row.name || !row.contact || !row.issue) { log("ticket: fill name, contact, issue first."); return; }
    // Modern non-cancelable submit progress: staged bar until fully submitted.
    const uplov = document.createElement("div");
    uplov.className = "uplov";
    uplov.innerHTML = `<div class="uplcard"><h3>📤 Submitting report…</h3><p>Please keep the app open.</p><div class="upltrack"><div class="uplfill"></div></div><div class="uplstage"></div><div class="uplwarn">Do not close or go back until it finishes.</div></div>`;
    const uplfill = uplov.querySelector(".uplfill"), uplstage = uplov.querySelector(".uplstage");
    const uplSet = (pct, label) => { if (uplfill) uplfill.style.width = pct + "%"; if (uplstage) uplstage.textContent = label || ""; };
    document.body.appendChild(uplov);
    uplSet(8, "Preparing…");
    const btn = $("supportSubmitBtn");
    try {
      if (btn) btn.disabled = true;
      let photos = [...document.querySelectorAll("#supportPhotoPreviewEl img")].map((i) => i.src).slice(0, 3);
      uplSet(20, photos.length ? `Uploading ${photos.length} photo${photos.length > 1 ? "s" : ""}…` : "No photos to upload…");
      const urls = await uploadPhotosToSupabase(photos);
      if (urls) photos = urls;
      uplSet(55, "Photos done.");
      let videos = [];
      if (ticketVideoFiles.length) {
        uplSet(62, `Uploading video${ticketVideoFiles.length > 1 ? "s" : ""}…`);
        const vu = await uploadTicketVideos(ticketVideoFiles);
        if (vu) videos = vu;
      }
      uplSet(82, "Saving your report…");
      const saved = await saveTicket(cfg, { ...row, photos, videos });
      uplSet(100, "Submitted!");
      const parts = [];
      if (photos.length) parts.push(photos.length + " photo" + (photos.length > 1 ? "s" : ""));
      if (videos.length) parts.push(videos.length + " video" + (videos.length > 1 ? "s" : ""));
      if ($("supportNoteEl")) $("supportNoteEl").textContent = `Ticket ${saved.id} submitted (pending)${parts.length ? " with " + parts.join(" and ") : ""}. See Track tab.`;
      log(`ticket ${saved.id} submitted (pending) (${saved.where}${parts.length ? ", " + parts.join(" + ") : ""}).`);
      // First remotely-hosted photo (Supabase public URL) rides along in the
      // push so the notification shows the client's picture. Local-only
      // blob:/data: previews are skipped — SW can't fetch those and a data
      // URL would blow the ~4KB push payload limit.
      const pushImg = (photos.find((u) => /^https?:\/\//i.test(u || "")) || "");
      log(`push ticket img: ${pushImg ? "yes" : "no (photo not uploaded remotely)"}.`);
      if (pushImg) checkPhotoPublic(pushImg);
      notifyPushServer("ticket", "⚠️ Support ticket", `${row.name} · ${row.contact} — ${(row.issue || "").slice(0, 80)}`, pushImg);
      const pi = $("supportPhotoInput"); if (pi) pi.value = "";
      const pv = $("supportPhotoPreviewEl"); if (pv) pv.innerHTML = "";
      const vi = $("supportVideoInput"); if (vi) vi.value = "";
      const vv = $("supportVideoPreviewEl"); if (vv) { vv.querySelectorAll("video").forEach((v) => { try { URL.revokeObjectURL(v.src); } catch {} }); vv.innerHTML = ""; }
      ticketVideoFiles.length = 0;
      refreshTrack();
    } catch (e) { log("ticket: " + (e.message || e)); if ($("supportNoteEl")) $("supportNoteEl").textContent = "Submit failed: " + (e.message || e); }
    finally { uplov.remove(); if (btn) btn.disabled = false; }
  });

  on("trackRefreshBtn", withRefreshBar(refreshTrack));
  on("myQuotesRefreshBtn", withRefreshBar(refreshTrack));
  on("myTicketsRefreshBtn", withRefreshBar(refreshTrack));
  on("trackClearBtn", () => { clearDevice(); log("device data cleared."); refreshTrack(); });

  on("processQuotesRefreshBtn", withRefreshBar(refreshProcess));
  on("processTicketsRefreshBtn", withRefreshBar(refreshProcess));
  // Floating dev notification: jump to the section that still has unviewed items.
  on("devBadgeEl", () => {
    gotoTab("trackPageEl");
    const q = +($("devBadgeEl")?.dataset.q || 0);
    showDevView(q > 0 ? "process-quotes" : "process-tickets");
  });
  on("processQuotesSeenBtn", () => { lastProcess.quotes.forEach((r) => markDevSeen(r.id)); updateDevBadge(); });
  on("processTicketsSeenBtn", () => { lastProcess.tickets.forEach((r) => markDevSeen(r.id)); updateDevBadge(); });
  on("ledgerCertifiedRefreshBtn", withRefreshBar(() => refreshLedgerSections(true)));
  on("ledgerUncertifiedRefreshBtn", withRefreshBar(() => refreshLedgerSections(true)));
  // Client Track menu: My quotes / My tickets open as separate sub-pages with Back,
  // so long lists never mix.
  function showClientView(name) {
    showClientView.current = name;
    if ($("myRequestsGroupEl")) $("myRequestsGroupEl").hidden = name !== "menu";
    if ($("myQuotesGroupEl")) $("myQuotesGroupEl").hidden = name !== "quotes";
    if ($("myTicketsGroupEl")) $("myTicketsGroupEl").hidden = name !== "tickets";
    if ($("myWarrantiesGroupEl")) $("myWarrantiesGroupEl").hidden = name !== "warranties";
    if (name === "warranties") refreshMyWarranties();
  }
  // Developer Track menu: cards open Process / Certified / Non-certified as sub-pages with Back.
  function showDevView(name) {
    if ($("devMenuGroupEl")) $("devMenuGroupEl").hidden = name !== "menu";
    if ($("processQuotesGroupEl")) $("processQuotesGroupEl").hidden = name !== "process-quotes";
    if ($("processTicketsGroupEl")) $("processTicketsGroupEl").hidden = name !== "process-tickets";
    if ($("ledgerCertifiedGroupEl")) $("ledgerCertifiedGroupEl").hidden = name !== "certified";
    if ($("ledgerUncertifiedGroupEl")) $("ledgerUncertifiedGroupEl").hidden = name !== "uncertified";
    if (name === "process-quotes" || name === "process-tickets") refreshProcess();
    if (name === "certified" || name === "uncertified") refreshLedgerSections(true); // forced but sig-gated: fresh data, zero flicker
  }
  // Private video call for one quote/ticket. Same room id on both sides
  // (dna-<record id>); whoever arrives first waits in the call lobby.
  // Presence + invites ride on the Supabase call_rooms table (best-effort).
  async function openRecordCall(kind, id, isDev) {
    if (!cfg.livekitUrl) {
      log("video: LiveKit URL not set — add it in Profile > Backend keys first.");
      alert("LiveKit URL is not set on this device. Go to Profile > Backend keys, paste the wss:// URL, and press Save — then try the call again.");
      gotoTab("profilePageEl");
      return;
    }
    // Grab camera/mic IMMEDIATELY in the tap gesture. Any await (imports,
    // token fetch) before getUserMedia lets the browser auto-dismiss the
    // permission prompt ("Permission dismissed"). openCall publishes this stream.
    let preMedia = null;
    try {
      if (navigator.mediaDevices?.getUserMedia) {
        preMedia = navigator.mediaDevices.getUserMedia({ audio: true, video: true });
        preMedia.catch(() => {}); // mark handled now; openCall awaits the same promise later
      }
    } catch {}
    const label = kind === "q" ? "Quote" : "Ticket";
    try {
      const who = (isDev ? "technician-" : "client-") + Math.random().toString(36).slice(2, 8);
      let myEmail = null;
      try {
        const { getSupabase: gs } = await import("./supabase-client.js");
        const sbs = await gs(cfg);
        myEmail = (await sbs.auth.getSession()).data?.session?.user?.email || null;
      } catch {}
      await openCall({ url: cfg.livekitUrl, endpoint: cfg.livekitTokenEndpoint, roomName: "dna-" + id, title: `${label} ${id} — video call`, displayName: who, recordKind: kind, recordId: id, myRole: isDev ? "dev" : "client", myEmail, sbCfg: cfg, preMedia });
    } catch (e) {
      log("video: " + (e.message || e)); alert("Video call failed: " + (e.message || e));
      try { const s = await preMedia; s?.getTracks?.().forEach((t) => { try { t.stop(); } catch {} }); } catch {}
    }
  }
  // Rooms I own + presence heartbeat live at module scope (used by refreshTrack
  // and by the boot intervals below).
  // Client invite watcher: pending dev invitations on my device records pop a
  // bottom sheet with Join. Checks every 5s; silent when Supabase is off.
  let invSheetOpen = false;
  function showInviteSheet(kind, id, room) {
    if (invSheetOpen || document.querySelector(".callov")) return;
    invSheetOpen = true;
    const label = kind === "q" ? "Quote" : "Ticket";
    const back = document.createElement("div");
    back.className = "invback";
    back.innerHTML = `<div class="invsheet"><div class="grab"></div><h3>📞 Video call invitation</h3><p>Your technician invites you to a video call about ${label} <b>${id}</b>. Join now?</p><div class="invrow"><button type="button" class="invjoin">Join now</button><button type="button" class="invlate">Not now</button></div></div>`;
    document.body.appendChild(back);
    const done = async (accept) => {
      try {
        const { getSupabase: gs } = await import("./supabase-client.js");
        const sb = await gs(cfg);
        await sb.from("call_rooms").upsert({ room, invite: accept ? "accepted" : "declined", updated_at: new Date().toISOString() }, { onConflict: "room" });
      } catch {}
      back.remove();
      invSheetOpen = false;
      if (accept) openRecordCall(kind, id, false);
    };
    back.querySelector(".invjoin").onclick = () => done(true);
    back.querySelector(".invlate").onclick = () => done(false);
  }
  async function checkCallInvites() {
    try {
      if (!cfg?.supabaseUrl || !cfg?.supabaseAnonKey) return;
      if (invSheetOpen || document.querySelector(".callov")) return;
      const mine = myCallRooms(true); // processing owned records only
      if (!mine.length) return;
      const { getSupabase: gs } = await import("./supabase-client.js");
      const sb = await gs(cfg);
      try {
        const { data: { session } } = await sb.auth.getSession();
        if (session?.user && isDeveloper(session.user)) return; // devs send invites, they don't receive them
      } catch {}
      const rooms = mine.map((r) => "dna-" + r.id);
      const since = new Date(Date.now() - 5 * 60 * 1000).toISOString();
      const { data } = await sb.from("call_rooms").select("room,record_kind,record_id,invite_at").in("room", rooms).eq("invite", "pending").gt("invite_at", since).order("invite_at", { ascending: false }).limit(1);
      const inv = data?.[0];
      if (inv) showInviteSheet(inv.record_kind || "q", inv.record_id || inv.room.slice(4), inv.room);
    } catch {}
  }
  setInterval(heartbeatMyCalls, 45000);
  setInterval(checkCallInvites, 5000);
  setInterval(heartbeatPresence, 15000); // online stamp for the ledger (~30s throttle inside)
  heartbeatPresence();
  // Developer badge stays fresh even off the Track tab (cheap: skips work on no-change).
  setInterval(() => { try { if (isDevMode && $("trackPageEl")?.hidden) refreshProcess(); } catch {} }, 30000);
  window.__dnaTestInvite = (kind, id) => showInviteSheet(kind, id, "dna-" + id); // manual preview of the invite sheet
  // AUTOMATIC REFRESH: no more manual Refresh taps. Every SECOND the visible
  // view re-syncs (Track list / Process list) — but the screen only re-renders
  // when data actually changed (no flicker, taps never interrupted).
  // Invites are checked every 5s above. Skips while tab hidden or a refresh
  // is already running.
  function autoRefresh() {
    try {
      if (document.hidden) return;
      if (!$("trackPageEl")?.hidden) {
        refreshTrack();
        if (!$("processQuotesGroupEl")?.hidden || !$("processTicketsGroupEl")?.hidden) refreshProcess();
        // Ledger presence re-syncs (throttled 15s inside); the ONLINE dots
        // themselves flip every second via tickPresenceDots.
        if (!$("ledgerCertifiedGroupEl")?.hidden || !$("ledgerUncertifiedGroupEl")?.hidden) refreshLedgerSections();
      }
    } catch {}
  }
  setInterval(autoRefresh, 1000);
  const wakeUp = () => { try { if (!document.hidden) { autoRefresh(); heartbeatMyCalls(); heartbeatPresence(); checkCallInvites(); } } catch {} };
  document.addEventListener("visibilitychange", wakeUp);
  window.addEventListener("focus", wakeUp);
  $("trackPageEl")?.addEventListener("click", async (e) => {
    const cv = e.target.closest?.("[data-clientview]");
    if (cv) { showClientView(cv.dataset.clientview); return; }
    const dv = e.target.closest?.("[data-devview]");
    if (dv) { showDevView(dv.dataset.devview); return; }
    const cb = e.target.closest?.("[data-call]");
    if (cb) { openRecordCall(cb.dataset.ckind, cb.dataset.call, false); return; }
    const ex = e.target.closest?.("[data-expand]");
    if (ex) {
      const key = ex.dataset.expand;
      const d = document.getElementById("det-" + key);
      if (d) {
        const wasHidden = d.hidden;
        d.hidden = !d.hidden;
        ex.setAttribute("aria-expanded", String(!d.hidden));
        if (d.hidden) openCards.delete(key); else openCards.add(key);
        // Developer viewed this quote/ticket: drop it from the badge count.
        if (wasHidden && (key.startsWith("dq-") || key.startsWith("dt-"))) {
          markDevSeen(key.slice(3));
          try { ex.querySelector(".newpill")?.remove(); } catch {}
          updateDevBadge();
        }
      }
      return;
    }
    const b = e.target.closest?.("[data-act]");
    if (!b) return;
    const [kind, ...rest] = (b.dataset.act || "").split("-");
    const act = rest.join("-"), id = b.dataset.pid;
    if (!kind || !act || (!id && !b.dataset.email)) return;
    if (act === "view") {
      const d = document.getElementById("det-" + id);
      if (d) { d.hidden = !d.hidden; b.textContent = d.hidden ? "View details" : "Hide"; }
      return;
    }
    if (act === "call") { openRecordCall(kind, id, true); return; }
    if (kind === "ledger") {
      const em = b.dataset.email;
      if (!em) return;
      if (act === "cert") { openCertDialog(em); return; } // dialog saves the warranty + certifies
      if (act === "warranty-del") {
        const serial = b.dataset.serial;
        if (!serial) return;
        try {
          b.disabled = true;
          const { getSupabase } = await import("./supabase-client.js");
          const sb = await getSupabase(cfg);
          const { error, data } = await sb.from("warranties").delete().eq("serial", serial).select("serial");
          if (error) throw error;
          if (!data?.length) throw new Error("blocked by database policy — run the setup SQL.");
          localWarranties.remove(serial);
          log(`ledger: warranty ${serial} removed.`);
          refreshLedgerSections(true);
        } catch (err) { log("ledger: " + (err.message || err)); b.disabled = false; }
        return;
      }
      try {
        b.disabled = true;
        const { getSupabase } = await import("./supabase-client.js");
        const sb = await getSupabase(cfg);
        if (act === "del") {
          const { error, data } = await sb.from("clients").delete().eq("email", em).select("email");
          if (error) throw error;
          if (!data?.length) throw new Error("blocked by database policy — run the setup SQL.");
        } else if (act === "uncert") {
          const { error, data } = await sb.from("clients").update({ is_certified: false, certified_at: null }).eq("email", em).select("email");
          if (error) throw error;
          if (!data?.length) throw new Error("blocked by database policy — run the setup SQL.");
        } else return;
        log(`ledger: ${em} -> ${act}.`);
        refreshLedgerSections(true);
      } catch (err) { log("ledger: " + (err.message || err)); b.disabled = false; }
      return;
    }
    const tbl = kind === "q" ? "quotes" : "tickets";
    try {
      b.disabled = true;
      const { getSupabase } = await import("./supabase-client.js");
      const sb = await getSupabase(cfg);
      if (act === "del") {
        const { error, data } = await sb.from(tbl).delete().eq("id", id).select("id");
        if (error) throw error;
        if (!data?.length) throw new Error("blocked by database policy — run the setup SQL.");
      } else {
        const { error, data } = await sb.from(tbl).update({ status: act }).eq("id", id).select("id");
        if (error) throw error;
        if (!data?.length) throw new Error("blocked by database policy — run the setup SQL.");
      }
      log(`process: ${id} -> ${act}.`);
      refreshProcess(); refreshTrack();
    } catch (err) { log("process: " + (err.message || err)); b.disabled = false; }
  });

  // Email account: Supabase Auth. One account works on any device.
  async function refreshAuth() {
    try {
      const { getSupabase } = await import("./supabase-client.js");
      const sb = await getSupabase(cfg);
      const { data: { session } } = await sb.auth.getSession();
      const user = session?.user || null;
      if ($("authTitleEl")) $("authTitleEl").textContent = user ? `Signed in as ${user.email}` : "Log in or create an account";
      if ($("authStatusEl") && !refreshAuth.msg) $("authStatusEl").textContent = user ? "Logged in on this device." : "One account works on any device. We will never share your email.";
      refreshAuth.msg = false;
      const emailFld = $("authEmailInput")?.closest(".fld"), passFld = $("authPassWrap");
      if (emailFld) emailFld.hidden = !!user;
      if (passFld) passFld.hidden = !!user;
      if ($("emailRegisterBtn")) $("emailRegisterBtn").hidden = !!user;
      if ($("emailLoginBtn")) $("emailLoginBtn").hidden = !!user;
      if ($("googleLoginBtn")) $("googleLoginBtn").hidden = !!user;
      if ($("logoutBtn")) $("logoutBtn").hidden = !user;
      myEmail = user?.email || null;
      if (myEmail) { try { heartbeatPresence(); } catch {} } // stamp online at once, don't wait for the 15s tick
      // Guest quotes survive registration: stamp this device's ownerless rows
      // with the new account email (local + best-effort Supabase), so the
      // quote follows the account to any device and never vanishes.
      if (myEmail) {
        try {
          adoptDeviceRows(cfg, myEmail).then((n) => {
            if (n > 0) { try { refreshTrack._sig = null; } catch {} try { refreshTrack(); } catch {} }
          }).catch(() => {});
        } catch {}
      }
      // Account switched (login/logout/different user): drop the freshness
      // signature so the next refreshTrack re-renders even if the new
      // account happens to have the same list shape (e.g. both empty), and
      // immediately re-sync so the old account's rows vanish at once.
      if (refreshAuth._em !== (myEmail || "")) {
        refreshAuth._em = myEmail || "";
        try { refreshTrack._sig = null; } catch {}
        try { refreshTrack(); } catch {}
      }
      const dev = isDeveloper(user);
      isDevMode = dev;
      updateDevBadge();
      if (dev && !adminUnlocked) { adminUnlocked = true; applyAdmin(); } // devs always see Backend keys + System log
      if ($("devMenuGroupEl")) $("devMenuGroupEl").hidden = !dev;
      if (!dev) {
        if ($("processQuotesGroupEl")) $("processQuotesGroupEl").hidden = true;
        if ($("processTicketsGroupEl")) $("processTicketsGroupEl").hidden = true;
        if ($("ledgerCertifiedGroupEl")) $("ledgerCertifiedGroupEl").hidden = true;
        if ($("ledgerUncertifiedGroupEl")) $("ledgerUncertifiedGroupEl").hidden = true;
      } else if (showDevView.lastDev !== true) {
        showDevView("menu"); // fresh dev login -> start at cards menu
      }
      showDevView.lastDev = dev;
      if (dev) {
        ["myRequestsGroupEl", "myQuotesGroupEl", "myTicketsGroupEl", "myWarrantiesGroupEl"].forEach((id) => { const g = $(id); if (g) g.hidden = true; });
      } else if (showClientView.lastDev === true) {
        showClientView("menu"); // just left dev mode -> back to client menu
      }
      showClientView.lastDev = dev;
      if (user?.email) {
        try {
          const { getSupabase: gsu } = await import("./supabase-client.js");
          const sbu = await gsu(cfg);
          await sbu.from("clients").upsert({ email: user.email, user_id: user.id }, { onConflict: "email" });
        } catch {}
      }
      refreshSupportGate();
      if (!refreshAuth.subscribed) {
        refreshAuth.subscribed = true;
        sb.auth.onAuthStateChange(() => refreshAuth());
      }
    } catch (e) { if ($("authStatusEl")) $("authStatusEl").textContent = "Auth unavailable: " + (e.message || e); }
  }
  const authCreds = () => ({ email: ($("authEmailInput")?.value || "").trim(), pw: $("authPasswordInput")?.value || "" });
  on("emailRegisterBtn", async () => {
    const { email, pw } = authCreds();
    if (!email || pw.length < 6) { refreshAuth.msg = true; if ($("authStatusEl")) $("authStatusEl").textContent = "Enter an email and a password with at least 6 characters."; return; }
    try {
      refreshAuth.msg = true;
      if ($("authStatusEl")) $("authStatusEl").textContent = "Creating account…";
      const { getSupabase } = await import("./supabase-client.js");
      const sb = await getSupabase(cfg);
      const { data, error } = await sb.auth.signUp({ email, password: pw });
      if (error) throw error;
      if ($("authStatusEl")) $("authStatusEl").textContent = data.session ? "Account created — you are logged in." : "Account created — check your email to confirm, then log in.";
      refreshAuth();
    } catch (e) { if ($("authStatusEl")) $("authStatusEl").textContent = "Register: " + (e.message || e); }
  });
  on("emailLoginBtn", async () => {
    const { email, pw } = authCreds();
    if (!email || !pw) { refreshAuth.msg = true; if ($("authStatusEl")) $("authStatusEl").textContent = "Enter your email and password."; return; }
    try {
      refreshAuth.msg = true;
      if ($("authStatusEl")) $("authStatusEl").textContent = "Logging in…";
      const { getSupabase } = await import("./supabase-client.js");
      const sb = await getSupabase(cfg);
      const { error } = await sb.auth.signInWithPassword({ email, password: pw });
      if (error) throw error;
      if ($("authStatusEl")) $("authStatusEl").textContent = "Logged in.";
      refreshAuth();
    } catch (e) { if ($("authStatusEl")) $("authStatusEl").textContent = "Login: " + (e.message || e); }
  });
  on("logoutBtn", async () => {
    try {
      const { getSupabase } = await import("./supabase-client.js");
      const sb = await getSupabase(cfg);
      await sb.auth.signOut();
    } catch (e) { log("logout: " + (e.message || e)); }
    refreshAuth.msg = true;
    if ($("authStatusEl")) $("authStatusEl").textContent = "Logged out.";
    refreshAuth();
  });
  on("googleLoginBtn", async () => {
    try {
      refreshAuth.msg = true;
      if ($("authStatusEl")) $("authStatusEl").textContent = "Opening Google…";
      const { getSupabase } = await import("./supabase-client.js");
      const sb = await getSupabase(cfg);
      const redirectTo = location.origin + location.pathname;
      const { data, error } = await sb.auth.signInWithOAuth({ provider: "google", options: { redirectTo, skipBrowserRedirect: true } });
      if (error) throw error;
      if (data?.url) {
        const w = window.open(data.url, "_blank", "noopener");
        if (!w) window.location.href = data.url; // popup blocked: full redirect instead
        else if ($("authStatusEl")) $("authStatusEl").textContent = "Continue with Google in the new tab, then come back here.";
      }
    } catch (e) { if ($("authStatusEl")) $("authStatusEl").textContent = "Google: " + (e.message || e); }
  });
  refreshAuth();

  // Install prompt: Web Install API when available, beforeinstallprompt fallback.
  const installBtn = $("installBtn"), installStatus = $("installStatusEl");
  const supportsWebInstall = typeof Navigator !== "undefined" && typeof Navigator.prototype.install === "function";
  let deferredPrompt;
  if (supportsWebInstall && installBtn) installBtn.hidden = false;
  window.addEventListener("beforeinstallprompt", (e) => {
    e.preventDefault();
    deferredPrompt = e;
    if (installBtn && !supportsWebInstall) installBtn.hidden = false;
  });
  on("installBtn", async () => {
    if (!installBtn) return;
    installBtn.setAttribute("aria-disabled", "true");
    try {
      if (supportsWebInstall) {
        await navigator.install();
        if (installStatus) installStatus.textContent = "The app was installed or opened.";
        installBtn.hidden = true;
      } else if (deferredPrompt) {
        const pe = deferredPrompt;
        deferredPrompt = undefined;
        await pe.prompt();
        const { outcome } = await pe.userChoice;
        if (installStatus) installStatus.textContent = outcome === "accepted" ? "The app was installed." : "Installation canceled.";
        if (!deferredPrompt) installBtn.hidden = true;
      }
    } catch (err) {
      if (installStatus) installStatus.textContent = "Installation was canceled or could not complete.";
    } finally {
      installBtn.removeAttribute("aria-disabled");
    }
  });

  const photoInput = $("supportPhotoInput");
  if (photoInput) photoInput.addEventListener("change", async () => {
    const prev = $("supportPhotoPreviewEl");
    if (prev) prev.innerHTML = "";
    const files = [...(photoInput.files || [])].slice(0, 3);
    for (const f of files) {
      try {
        const d = await compressPhoto(f);
        if (prev) prev.innerHTML += `<img src="${d}" alt="" />`;
      } catch {}
    }
  });

  // Issue videos (optional, up to 2, 50MB each). Kept as Files and uploaded
  // directly on submit — no dataURLs, so big videos never bloat memory.
  const ticketVideoFiles = [];
  const MAX_TICKET_VIDEOS = 2, MAX_TICKET_VIDEO_BYTES = 50 * 1024 * 1024;
  const videoInput = $("supportVideoInput");
  if (videoInput) videoInput.addEventListener("change", () => {
    const prev = $("supportVideoPreviewEl");
    ticketVideoFiles.length = 0;
    if (prev) { prev.querySelectorAll("video").forEach((v) => { try { URL.revokeObjectURL(v.src); } catch {} }); prev.innerHTML = ""; }
    const files = [...(videoInput.files || [])];
    let skipped = 0;
    for (const f of files) {
      if (ticketVideoFiles.length >= MAX_TICKET_VIDEOS) break;
      if (f.size > MAX_TICKET_VIDEO_BYTES) { skipped++; continue; }
      ticketVideoFiles.push(f);
      if (prev) {
        const url = URL.createObjectURL(f);
        prev.innerHTML += `<video src="${url}" muted playsinline preload="metadata" controls></video>`;
      }
    }
    if (skipped && $("supportNoteEl")) $("supportNoteEl").textContent = `${skipped} video${skipped > 1 ? "s" : ""} skipped — 50MB max each.`;
  });

  on("registerBtn", async () => {
    try {
      const name = ($("usernameInput")?.value || "user").trim() || "user";
      const id = await registerPasskey(name);
      paint(); log("passkey registered: " + id.slice(0, 16) + "…");
    } catch (e) { log("register: " + (e.message || e)); }
  });
  on("loginBtn", async () => {
    try { const id = await loginPasskey(); log("passkey login: " + id.slice(0, 16) + "…"); }
    catch (e) { log("login: " + (e.message || e)); }
  });
}

window.addEventListener("DOMContentLoaded", boot);
if (document.readyState !== "loading") boot();
