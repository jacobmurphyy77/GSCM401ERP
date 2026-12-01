import { createClient } from '@supabase/supabase-js';
import { getSupabaseEnv } from './supabase/env';
import { scanCipher, type ScanPair, type ScanMessage } from './phone-scanner';

export async function openPhoneChannel(pair: ScanPair, receive: (message: ScanMessage) => void | Promise<void>, status: (connected: boolean) => void) {
  const cipher = await scanCipher(pair), env = getSupabaseEnv();
  // A separate anonymous client keeps employee authentication out of the scanner relay.
  const client = createClient(env.supabaseUrl, env.supabasePublishableKey, { auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false } }); let joined = false, closed = false;
  const channel = client.channel(`wcw-phone-${pair.room}`, { config: { broadcast: { ack: true, self: false }, private: false } });
  channel.on('broadcast', { event: 'scanner' }, async ({ payload }) => {
    if (closed || Date.now() >= pair.expires) return;
    const message = await cipher.open(payload); if (!message || closed) return;
    try { await receive(message); } catch { /* Malformed or interrupted peer input cannot break the workspace. */ }
  }).subscribe(state => { joined = state === 'SUBSCRIBED'; if (!closed) status(joined); });
  return {
    async send(message: ScanMessage) {
      if (closed || !joined || Date.now() >= pair.expires) throw new Error('Connection is unavailable. Keep both screens open and retry.');
      const result = await channel.send({ type: 'broadcast', event: 'scanner', payload: await cipher.seal(message) }, { timeout: 4000 });
      if (result !== 'ok') throw new Error('The message was not confirmed. Retry the same scan.');
    },
    close() { closed = true; joined = false; void client.removeChannel(channel); },
  };
}
export type PhoneChannel = Awaited<ReturnType<typeof openPhoneChannel>>;
