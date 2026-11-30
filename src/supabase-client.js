// Lazy Supabase client — only loads the SDK when actually configured.
let cached = null;
export async function getSupabase(cfg) {
  if (cached) return cached;
  if (!cfg.supabaseUrl || !cfg.supabaseAnonKey) throw new Error("Supabase not configured (set URL + anon key).");
  const { createClient } = await import("https://esm.sh/@supabase/supabase-js@2.44.4");
  cached = createClient(cfg.supabaseUrl, cfg.supabaseAnonKey);
  return cached;
}
export async function testSupabase(cfg) {
  const sb = await getSupabase(cfg);
  // Lightweight auth-settings probe; works even with an empty database.
  const { error } = await sb.auth.getSession();
  if (error) throw error;
  return true;
}
