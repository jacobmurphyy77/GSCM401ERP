import { createClient } from "@supabase/supabase-js";
import { getSupabaseEnv } from "./env";

export function createRecoveryClient() {
  const { supabaseUrl, supabasePublishableKey } = getSupabaseEnv();
  // This static page accepts Supabase's email recovery fragment, including when
  // opened on another device. Keep its temporary session in memory, separate
  // from the normal cookie-backed PKCE client and any already signed-in account.
  return createClient(supabaseUrl, supabasePublishableKey, {
    auth: {
      flowType: "implicit",
      storageKey: "wcw-password-recovery",
      persistSession: false,
      autoRefreshToken: false,
      detectSessionInUrl: false,
    },
  });
}
