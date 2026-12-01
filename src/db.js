// Quotes + support tickets: Supabase when configured, localStorage fallback so the demo always works.
const Q_KEY = "company-quotes-v1";
const T_KEY = "company-tickets-v1";

function readLS(key) {
  try { return JSON.parse(localStorage.getItem(key) || "[]"); } catch { return []; }
}
function writeLS(key, rows) {
  try { localStorage.setItem(key, JSON.stringify(rows)); } catch {}
}

export async function saveQuote(cfg, row) {
  const rec = { id: "Q-" + Date.now().toString(36).toUpperCase(), created_at: new Date().toISOString(), status: "pending", ...row };
  if (rec.owner_email) rec.owner_email = String(rec.owner_email).trim().toLowerCase() || null;
  // Device ownership index: remember every id filed on THIS device, even when
  // the Supabase insert succeeds — otherwise a reload would lose the link and
  // a logged-out filer could never see their own Supabase-only row again.
  const rememberDevice = (r) => {
    try {
      const cur = readLS(Q_KEY);
      if (!cur.some((x) => x && x.id === r.id)) { cur.unshift(r); writeLS(Q_KEY, cur.slice(0, 50)); }
    } catch {}
  };
  // Try Supabase first
  try {
    if (cfg?.supabaseUrl && cfg?.supabaseAnonKey) {
      const { getSupabase } = await import("./supabase-client.js");
      const sb = await getSupabase(cfg);
      const { error } = await sb.from("quotes").insert(rec);
      if (!error) { rememberDevice(rec); return { ...rec, where: "supabase" }; }
    }
  } catch {}
  rememberDevice(rec);
  return { ...rec, where: "device" };
}

export async function saveTicket(cfg, row) {
  const rec = { id: "S-" + Date.now().toString(36).toUpperCase(), created_at: new Date().toISOString(), status: "pending", ...row };
  if (rec.owner_email) rec.owner_email = String(rec.owner_email).trim().toLowerCase() || null;
  const rememberDevice = (r) => {
    try {
      const cur = readLS(T_KEY);
      if (!cur.some((x) => x && x.id === r.id)) { cur.unshift(r); writeLS(T_KEY, cur.slice(0, 50)); }
    } catch {}
  };
  try {
    if (cfg?.supabaseUrl && cfg?.supabaseAnonKey) {
      const { getSupabase } = await import("./supabase-client.js");
      const sb = await getSupabase(cfg);
      const { error } = await sb.from("tickets").insert(rec);
      if (!error) { rememberDevice(rec); return { ...rec, where: "supabase" }; }
    }
  } catch {}
  rememberDevice(rec);
  return { ...rec, where: "device" };
}

// Guest-to-account adoption: a quote filed WITHOUT an account (no owner_email)
// belongs to this device. The moment the filer registers/logs in, stamp those
// device rows with the new account email — locally always, plus best-effort in
// Supabase — so the quote follows the account to any device and never vanishes.
export async function adoptDeviceRows(cfg, emailArg) {
  const em = String(typeof emailArg === "object" ? emailArg?.email : emailArg || "").trim().toLowerCase() || null;
  if (!em) return 0;
  let adopted = 0;
  const adoptLocal = (key) => {
    const cur = readLS(key);
    let touched = false;
    for (const r of cur) {
      if (r && r.id && !String(r.owner_email || "").trim()) { r.owner_email = em; touched = true; adopted++; }
    }
    if (touched) writeLS(key, cur);
    return cur.filter((r) => r && r.id && String(r.owner_email || "").trim().toLowerCase() === em).map((r) => ({ id: r.id }));
  };
  const qAdopted = adoptLocal(Q_KEY);
  const tAdopted = adoptLocal(T_KEY);
  if (!adopted) return 0;
  try {
    if (cfg?.supabaseUrl && cfg?.supabaseAnonKey) {
      const { getSupabase } = await import("./supabase-client.js");
      const sb = await getSupabase(cfg);
      const jobs = [];
      for (const r of qAdopted) jobs.push(sb.from("quotes").update({ owner_email: em }).eq("id", r.id).then(() => {}).catch(() => {}));
      for (const r of tAdopted) jobs.push(sb.from("tickets").update({ owner_email: em }).eq("id", r.id).then(() => {}).catch(() => {}));
      await Promise.all(jobs);
    }
  } catch {}
  return adopted;
}

export async function listMine(cfg, emailArg) {
  // Client privacy: a client only ever sees their OWN rows —
  //   (a) ids filed on this device (localStorage index, works logged-out), or
  //   (b) Supabase rows stamped with their signed-in email (any device).
  // Other users' rows are never returned here, so the Track UI cannot render them.
  const em = String(typeof emailArg === "object" ? emailArg?.email : emailArg || "").trim().toLowerCase() || null;
  const localQuotes = readLS(Q_KEY);
  const localTickets = readLS(T_KEY);
  const qIds = localQuotes.map((r) => r && r.id).filter(Boolean);
  const tIds = localTickets.map((r) => r && r.id).filter(Boolean);
  const byId = (rows) => {
    const m = new Map();
    for (const r of rows) if (r && r.id && !m.has(r.id)) m.set(r.id, r);
    return m;
  };
  const owned = (r) => {
    if (!r || !r.id) return false;
    if (qIds.includes(r.id) || tIds.includes(r.id)) return true;
    return !!(em && String(r.owner_email || "").trim().toLowerCase() === em);
  };
  const sortNew = (rows) => rows.slice().sort((a, b) => String(b.created_at || "").localeCompare(String(a.created_at || "")));
  try {
    if (cfg?.supabaseUrl && cfg?.supabaseAnonKey) {
      const { getSupabase } = await import("./supabase-client.js");
      const sb = await getSupabase(cfg);
      if (!em) {
        // Logged-out: only this device's rows. Refresh their status from
        // Supabase by id (so "processing/done" still updates) without ever
        // pulling other users' rows.
        const qMap = byId(localQuotes), tMap = byId(localTickets);
        if (qIds.length) {
          try {
            const q = await sb.from("quotes").select("*").in("id", qIds.slice(0, 50));
            if (!q.error && q.data) for (const r of q.data) qMap.set(r.id, { ...qMap.get(r.id), ...r });
          } catch {}
        }
        if (tIds.length) {
          try {
            const t = await sb.from("tickets").select("*").in("id", tIds.slice(0, 50));
            if (!t.error && t.data) for (const r of t.data) tMap.set(r.id, { ...tMap.get(r.id), ...r });
          } catch {}
        }
        return { quotes: sortNew([...qMap.values()]), tickets: sortNew([...tMap.values()]) };
      }
      // Logged-in: fetch ONLY my email's rows + my device ids. Other users'
      // rows never leave the server in these queries.
      const qMap = new Map(), tMap = new Map();
      try {
        const q = await sb.from("quotes").select("*").eq("owner_email", em).order("created_at", { ascending: false }).limit(50);
        if (!q.error && q.data) for (const r of q.data) if (r && r.id) qMap.set(r.id, r);
      } catch {}
      // Device rows whose owner_email is missing/different (e.g. filed while
      // logged-out, legacy rows): pull them by id so status stays fresh.
      const missingQ = qIds.filter((id) => !qMap.has(id));
      if (missingQ.length) {
        try {
          const q2 = await sb.from("quotes").select("*").in("id", missingQ.slice(0, 50));
          if (!q2.error && q2.data) for (const r of q2.data) if (r && r.id && owned(r)) qMap.set(r.id, r);
        } catch {}
      }
      for (const r of localQuotes) if (r && r.id && !qMap.has(r.id) && owned(r)) qMap.set(r.id, r);
      try {
        const t = await sb.from("tickets").select("*").eq("owner_email", em).order("created_at", { ascending: false }).limit(50);
        if (!t.error && t.data) for (const r of t.data) if (r && r.id) tMap.set(r.id, r);
      } catch {}
      const missingT = tIds.filter((id) => !tMap.has(id));
      if (missingT.length) {
        try {
          const t2 = await sb.from("tickets").select("*").in("id", missingT.slice(0, 50));
          if (!t2.error && t2.data) for (const r of t2.data) if (r && r.id && owned(r)) tMap.set(r.id, r);
        } catch {}
      }
      for (const r of localTickets) if (r && r.id && !tMap.has(r.id) && owned(r)) tMap.set(r.id, r);
      return { quotes: sortNew([...qMap.values()].filter(owned)), tickets: sortNew([...tMap.values()].filter(owned)) };
    }
  } catch {}
  return { quotes: sortNew(localQuotes.filter(owned)), tickets: sortNew(localTickets.filter(owned)) };
}

export function clearDevice() {
  try { localStorage.removeItem(Q_KEY); localStorage.removeItem(T_KEY); } catch {}
}

// Records filed on THIS device (ownership-safe: only these get presence
// heartbeats and invite checks, so one client never signals another's record).
export function deviceRecords() {
  const out = [];
  for (const r of readLS(Q_KEY)) out.push({ kind: "q", id: r.id, status: r.status });
  for (const r of readLS(T_KEY)) out.push({ kind: "t", id: r.id, status: r.status });
  return out.filter((r) => r.id);
}

export const tablesSQL = `-- Run in Supabase > SQL Editor > New query > Run
create table if not exists quotes (
  id text primary key,
  created_at timestamptz default now(),
  status text default 'pending',
  name text, contact text, service text, details text, budget text,
  owner_email text
);
create table if not exists tickets (
  id text primary key,
  created_at timestamptz default now(),
  status text default 'pending',
  name text, contact text, issue text, serial text,
  photos jsonb default '[]',
  videos jsonb default '[]',
  owner_email text
);
alter table quotes add column if not exists owner_email text;
alter table tickets add column if not exists owner_email text;
alter table tickets add column if not exists photos jsonb default '[]';
-- Photo storage (public bucket for ticket photos)
insert into storage.buckets (id, name, public) values ('ticket-photos', 'ticket-photos', true) on conflict (id) do nothing;
create policy "public read ticket photos" on storage.objects for select using (bucket_id = 'ticket-photos');
create policy "open insert ticket photos" on storage.objects for insert with check (bucket_id = 'ticket-photos');
alter table quotes enable row level security;
alter table tickets enable row level security;
create policy "open insert quotes" on quotes for insert with check (true);
create policy "open read quotes" on quotes for select using (true);
create policy "open delete quotes" on quotes for delete using (true);
create policy "open update quotes" on quotes for update using (true) with check (true);
create policy "open insert tickets" on tickets for insert with check (true);
create policy "open read tickets" on tickets for select using (true);
create policy "open delete tickets" on tickets for delete using (true);
create policy "open update tickets" on tickets for update using (true) with check (true);
create table if not exists clients (
  email text primary key,
  user_id uuid,
  is_certified boolean default false,
  certified_at timestamptz,
  last_seen timestamptz,
  created_at timestamptz default now()
);
alter table clients add column if not exists last_seen timestamptz;
alter table clients enable row level security;
create policy "open insert clients" on clients for insert with check (true);
create policy "open read clients" on clients for select using (true);
create policy "open update clients" on clients for update using (true) with check (true);
create policy "open delete clients" on clients for delete using (true);
-- Product/service warranties (one row per custom serial; set by developer in the Client ledger).
-- start_at defaults to the day it is certified; expires_at is computed by the app
-- from start_at + years/months/weeks/days, so the remaining time counts down by itself.
create table if not exists warranties (
  serial text primary key,
  created_at timestamptz default now(),
  client_email text,
  product text,
  years int default 0,
  months int default 0,
  weeks int default 0,
  days int default 0,
  start_at timestamptz default now(),
  expires_at timestamptz
);
alter table warranties enable row level security;
drop policy if exists "open insert warranties" on warranties;
drop policy if exists "open read warranties" on warranties;
drop policy if exists "open update warranties" on warranties;
drop policy if exists "open delete warranties" on warranties;
create policy "open insert warranties" on warranties for insert with check (true);
create policy "open read warranties" on warranties for select using (true);
create policy "open update warranties" on warranties for update using (true) with check (true);
create policy "open delete warranties" on warranties for delete using (true);
-- Video-call presence + invitations (one row per record room, e.g. 'dna-Q-ABC123').
-- client_seen/dev_seen = last heartbeat; invite = none|pending|accepted|declined.
create table if not exists call_rooms (
  room text primary key,
  record_kind text,
  record_id text,
  client_email text,
  client_seen timestamptz,
  dev_seen timestamptz,
  invite text default 'none',
  invite_at timestamptz,
  updated_at timestamptz default now()
);
alter table call_rooms enable row level security;
create policy "open insert call_rooms" on call_rooms for insert with check (true);
create policy "open read call_rooms" on call_rooms for select using (true);
create policy "open update call_rooms" on call_rooms for update using (true) with check (true);
create policy "open delete call_rooms" on call_rooms for delete using (true);
-- Phone-bar push subscriptions (one row per subscribed device; read is server-only via service key).
create table if not exists push_subs (
  endpoint text primary key,
  p256dh text not null,
  auth text not null,
  created_at timestamptz default now()
);
alter table push_subs enable row level security;
drop policy if exists "anon insert push_subs" on push_subs;
drop policy if exists "anon delete push_subs" on push_subs;
create policy "anon insert push_subs" on push_subs for insert to anon with check (true);
create policy "anon delete push_subs" on push_subs for delete to anon using (true);
`;
