# SPEC — Company profile with Quote + After-Sales Support

Business: customized solar solutions for residential and commercial properties — site assessment, system design, installation, maintenance, after-sales support.

Tabs:
1. Company — hero (company.js), stats, about, services, contact. CTAs jump to Quote/Support.
2. Quote — Get a Quote form: name, contact, service, details, budget. Saves to Supabase `quotes` else device. See Track.
3. Support — warranty checker demo, FAQ, ticket form (name/contact/serial/issue -> Supabase `tickets` else device), live video help via LiveKit room.
4. Track — my quotes + tickets + system log. Refresh + clear device.
5. Profile — passkeys, backend keys (Supabase URL/anon, LiveKit URL/token endpoint), save/test.

Supabase SQL (SQL Editor > Run):
create table if not exists quotes (id text primary key, created_at timestamptz default now(), status text default 'pending', name text, contact text, service text, details text, budget text);
create table if not exists tickets (id text primary key, created_at timestamptz default now(), status text default 'pending', name text, contact text, issue text, serial text, photos jsonb default '[]', videos jsonb default '[]');
Enable RLS + open insert/select policies for demo (see src/db.js tablesSQL).

Edit company info: src/company.js only.
