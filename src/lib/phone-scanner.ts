/** A QR grants temporary barcode-input access, never an employee login or ERP write permission. */
export const PHONE_SCAN_TTL = 10 * 60 * 1000;
export type ScanPair = { room: string; secret: string; expires: number };
export type ScanMessage = {
  kind: 'hello' | 'ready' | 'scan' | 'ack' | 'ping' | 'end'; from: string; to?: string;
  id?: string; barcode?: string; ok?: boolean; text?: string; title?: string; available?: boolean;
};
export type SealedScan = { v: 1; iv: string; data: string };
const encode = (bytes: Uint8Array) => btoa(String.fromCharCode(...bytes)).replaceAll('+', '-').replaceAll('/', '_').replace(/=+$/, '');
function decode(value: string) { const raw = atob(value.replaceAll('-', '+').replaceAll('_', '/')); return Uint8Array.from(raw, char => char.charCodeAt(0)); }
export function createScanPair(now = Date.now()): ScanPair { return { room: crypto.randomUUID(), secret: encode(crypto.getRandomValues(new Uint8Array(32))), expires: now + PHONE_SCAN_TTL }; }
export function scanPairLink(pair: ScanPair, origin: string, basePath = '') {
  const url = new URL(`${basePath}/phone-scanner/`, origin); url.hash = new URLSearchParams({ room: pair.room, key: pair.secret, exp: String(pair.expires) }).toString(); return url.href;
}
export function readScanPair(hash: string, now = Date.now()): ScanPair {
  const values = new URLSearchParams(hash.replace(/^#/, '')), room = values.get('room') ?? '', secret = values.get('key') ?? '', expires = Number(values.get('exp'));
  if (!/^[0-9a-f-]{36}$/i.test(room) || !/^[a-zA-Z0-9_-]{43}$/.test(secret) || decode(secret).length !== 32 || !Number.isSafeInteger(expires) || expires <= now || expires > now + PHONE_SCAN_TTL + 60000) throw new Error('This phone link is missing or expired. Open “Scan with phone” on the laptop and scan its new QR code.');
  return { room, secret, expires };
}
export async function scanCipher(pair: ScanPair) {
  const key = await crypto.subtle.importKey('raw', decode(pair.secret), 'AES-GCM', false, ['encrypt', 'decrypt']);
  const context = new TextEncoder().encode(`wcw-phone:${pair.room}`);
  return {
    async seal(message: ScanMessage): Promise<SealedScan> {
      const iv = crypto.getRandomValues(new Uint8Array(12));
      const data = await crypto.subtle.encrypt({ name: 'AES-GCM', iv, additionalData: context }, key, new TextEncoder().encode(JSON.stringify(message)));
      return { v: 1, iv: encode(iv), data: encode(new Uint8Array(data)) };
    },
    async open(value: unknown): Promise<ScanMessage | null> {
      try {
        const envelope = value as SealedScan;
        if (!envelope || envelope.v !== 1 || typeof envelope.iv !== 'string' || envelope.iv.length !== 16 || typeof envelope.data !== 'string' || envelope.data.length > 4096) return null;
        const bytes = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: decode(envelope.iv), additionalData: context }, key, decode(envelope.data));
        const m = JSON.parse(new TextDecoder().decode(bytes)) as ScanMessage;
        if (!m || !['hello', 'ready', 'scan', 'ack', 'ping', 'end'].includes(m.kind) || typeof m.from !== 'string' || !/^[0-9a-f-]{36}$/i.test(m.from)) return null;
        if (m.to !== undefined && (typeof m.to !== 'string' || !/^[0-9a-f-]{36}$/i.test(m.to))) return null;
        for (const [field, max] of [['id', 80], ['barcode', 128], ['text', 500], ['title', 140]] as const) if (m[field] !== undefined && (typeof m[field] !== 'string' || m[field]!.length > max)) return null;
        if (m.ok !== undefined && typeof m.ok !== 'boolean' || m.available !== undefined && typeof m.available !== 'boolean') return null;
        return m;
      } catch { return null; }
    },
  };
}
export type ScanReply = { ok: boolean; text: string };
/** Cache the result before applying input, so lost acknowledgements can be retried without another unit. */
export class ScanInbox {
  private results = new Map<string, { barcode: string; result: Promise<ScanReply> }>();
  private queue: Promise<unknown> = Promise.resolve();
  accept(id: string, barcode: string, apply: (barcode: string) => Promise<void> | void): Promise<ScanReply> {
    const previous = this.results.get(id);
    if (previous) return previous.barcode === barcode ? previous.result : Promise.resolve({ ok: false, text: 'This scan ID already belongs to another barcode.' });
    if (!/^[0-9a-f-]{36}$/i.test(id) || !barcode.trim() || barcode.length > 128 || this.results.size >= 400) return Promise.resolve({ ok: false, text: 'Start a new pairing session before scanning again.' });
    const result = this.queue.then(async () => {
      try { await apply(barcode); return { ok: true, text: `Accepted ${barcode} on the laptop.` }; }
      catch (error) { return { ok: false, text: (error instanceof Error ? error.message : 'The laptop could not accept this barcode.').slice(0, 450) }; }
    });
    this.results.set(id, { barcode, result }); this.queue = result; return result;
  }
}
