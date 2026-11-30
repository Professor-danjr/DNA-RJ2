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
  // Try Supabase first
  try {
    if (cfg?.supabaseUrl && cfg?.supabaseAnonKey) {
      const { getSupabase } = await import("./supabase-client.js");
      const sb = await getSupabase(cfg);
      const { error } = await sb.from("quotes").insert(rec);
      if (!error) return { ...rec, where: "supabase" };
    }
  } catch {}
  const cur = readLS(Q_KEY); cur.unshift(rec); writeLS(Q_KEY, cur);
  return { ...rec, where: "device" };
}

export async function saveTicket(cfg, row) {
  const rec = { id: "S-" + Date.now().toString(36).toUpperCase(), created_at: new Date().toISOString(), status: "pending", ...row };
  try {
    if (cfg?.supabaseUrl && cfg?.supabaseAnonKey) {
      const { getSupabase } = await import("./supabase-client.js");
      const sb = await getSupabase(cfg);
      const { error } = await sb.from("tickets").insert(rec);
      if (!error) return { ...rec, where: "supabase" };
    }
  } catch {}
  const cur = readLS(T_KEY); cur.unshift(rec); writeLS(T_KEY, cur);
  return { ...rec, where: "device" };
}

export async function listMine(cfg) {
  let quotes = readLS(Q_KEY);
  let tickets = readLS(T_KEY);
  try {
    if (cfg?.supabaseUrl && cfg?.supabaseAnonKey) {
      const { getSupabase } = await import("./supabase-client.js");
      const sb = await getSupabase(cfg);
      const q = await sb.from("quotes").select("*").order("created_at", { ascending: false }).limit(20);
      if (!q.error && q.data?.length) quotes = q.data;
      const t = await sb.from("tickets").select("*").order("created_at", { ascending: false }).limit(20);
      if (!t.error && t.data?.length) tickets = t.data;
    }
  } catch {}
  return { quotes, tickets };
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
  created_at timestamptz default now()
);
alter table clients enable row level security;
create policy "open insert clients" on clients for insert with check (true);
create policy "open read clients" on clients for select using (true);
create policy "open update clients" on clients for update using (true) with check (true);
create policy "open delete clients" on clients for delete using (true);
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
`;
