"use client";
import { useCallback, useEffect, useRef, useState } from 'react';
import Link from 'next/link';
import { Brand } from './brand';
import { BarcodeScanner } from './barcode-tools';
import { normalizeBarcode } from '@/src/lib/barcodes';
import { readScanPair, type ScanMessage } from '@/src/lib/phone-scanner';
import { openPhoneChannel, type PhoneChannel } from '@/src/lib/phone-scan-channel';

type Intent = { id: string; barcode: string };
type Waiter = { id: string; resolve: () => void; reject: (error: Error) => void; timer: ReturnType<typeof setTimeout> };
export default function PhoneBarcodeScanner() {
  const [phase, setPhase] = useState<'connecting' | 'paired' | 'ended'>('connecting'), [online, setOnline] = useState(false), [available, setAvailable] = useState(false), [visible, setVisible] = useState(true);
  const [title, setTitle] = useState('Waiting for laptop'), [message, setMessage] = useState('Connecting to your paired laptop…'), [last, setLast] = useState<{ ok: boolean; text: string } | null>(null);
  const [pending, setPending] = useState<Intent | null>(null), [sending, setSending] = useState(false), [scannerVersion, setScannerVersion] = useState(0);
  const channel = useRef<PhoneChannel | null>(null), sender = useRef(''), host = useRef<string | null>(null), pendingRef = useRef<Intent | null>(null), waiter = useRef<Waiter | null>(null), lastSeen = useRef(0), ended = useRef(false);
  const failWait = useCallback((error: Error) => {
    if (!waiter.current) return; clearTimeout(waiter.current.timer); const current = waiter.current; waiter.current = null; setSending(false); current.reject(error);
  }, []);
  const end = useCallback((text: string) => {
    ended.current = true; setPhase('ended'); setAvailable(false); setMessage(text); failWait(new Error(text)); channel.current?.close(); channel.current = null;
  }, [failWait]);
  useEffect(() => {
    let current = true; ended.current = false; sender.current = crypto.randomUUID();
    let expires = 0;
    try {
      const pair = readScanPair(window.location.hash); expires = pair.expires;
      // URL fragments are never sent to hosting; remove the capability from visible history once read.
      window.history.replaceState({}, '', `${window.location.pathname}${window.location.search}`);
      void openPhoneChannel(pair, (m: ScanMessage) => {
        if (!current || ended.current || m.from === sender.current || m.to !== sender.current) return;
        if (host.current && host.current !== m.from) return;
        if (m.kind === 'ready') {
          host.current = m.from; lastSeen.current = Date.now(); setPhase('paired'); setTitle(m.title || 'Laptop barcode scanner'); setAvailable(m.available !== false); setMessage('Connected. Scan a label to send it to the laptop.');
        }
        if (m.kind === 'ping' && host.current === m.from) { lastSeen.current = Date.now(); setAvailable(m.available !== false); void channel.current?.send({ kind: 'ping', from: sender.current, to: m.from }).catch(() => {}); }
        if (m.kind === 'ack' && host.current === m.from && m.id === pendingRef.current?.id && typeof m.ok === 'boolean') {
          lastSeen.current = Date.now(); const text = m.text || (m.ok ? 'Accepted on the laptop.' : 'The laptop did not accept this barcode.');
          setLast({ ok: m.ok, text }); pendingRef.current = null; setPending(null); setSending(false); setScannerVersion(v => v + 1);
          const waiting = waiter.current; waiter.current = null;
          if (waiting) { clearTimeout(waiting.timer); if (m.ok) waiting.resolve(); else waiting.reject(new Error(text)); }
        }
        if (m.kind === 'end') end(m.text || 'This pairing ended. Open a new QR code on the laptop.');
      }, ready => {
        if (!current || ended.current) return; setOnline(ready);
        if (ready) setTimeout(() => { void channel.current?.send({ kind: 'hello', from: sender.current }).catch(() => {}); }, 0);
        else { setAvailable(false); setMessage('Connection interrupted. Keep both screens open. Any unconfirmed scan can be retried safely.'); }
      }).then(transport => { if (!current || ended.current) transport.close(); else channel.current = transport; }).catch(() => { if (current) end('The phone relay could not connect. Start a new pairing on the laptop.'); });
    } catch (error) { end(error instanceof Error ? error.message : 'Scan a new QR code on the laptop.'); }
    const tick = setInterval(() => {
      if (!current || ended.current || !expires) return;
      if (Date.now() >= expires) { end('Pairing expired after 10 minutes. Connect again from the laptop.'); return; }
      if (Date.now() - lastSeen.current > 12000) {
        void channel.current?.send({ kind: 'hello', from: sender.current }).catch(() => {});
        if (host.current && Date.now() - lastSeen.current > 25000) { setAvailable(false); setMessage('The laptop is not responding. Reopen the paired workspace or start a new QR pairing there.'); }
      }
    }, 4000);
    const visibility = () => setVisible(!document.hidden);
    const newLink = () => { if (window.location.hash) window.location.reload(); };
    document.addEventListener('visibilitychange', visibility); window.addEventListener('hashchange', newLink);
    return () => {
      current = false; ended.current = true; clearInterval(tick); document.removeEventListener('visibilitychange', visibility); window.removeEventListener('hashchange', newLink);
      if (waiter.current) { clearTimeout(waiter.current.timer); waiter.current.reject(new Error('Scanner closed. Review the laptop before pairing again.')); waiter.current = null; }
      const transport = channel.current; channel.current = null;
      if (transport) void transport.send({ kind: 'end', from: sender.current, to: host.current ?? undefined }).catch(() => {}).finally(() => transport.close());
    };
  }, [end]);
  async function deliver(intent: Intent) {
    if (!channel.current || !host.current || ended.current) throw new Error('Connect to the laptop before scanning.');
    setSending(true); setLast(null);
    return new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => { failWait(new Error('The laptop has not confirmed this scan. Use Retry same scan below; check the laptop before scanning another item.')); }, 6500);
      waiter.current = { id: intent.id, resolve, reject, timer };
      void channel.current!.send({ kind: 'scan', from: sender.current, to: host.current!, ...intent }).catch(error => { if (waiter.current?.id === intent.id) failWait(error instanceof Error ? error : new Error('Connection interrupted. Retry the same scan.')); });
    });
  }
  async function scan(raw: string) {
    const barcode = normalizeBarcode(raw); if (!barcode || barcode.length > 128) throw new Error('Use a barcode or SKU up to 128 characters.');
    if (pendingRef.current && pendingRef.current.barcode !== barcode) throw new Error('Resolve the unconfirmed scan before scanning another item.');
    const intent = pendingRef.current ?? { id: crypto.randomUUID(), barcode }; pendingRef.current = intent; setPending(intent); await deliver(intent);
  }
  return <main className="phone-scanner-page"><header><Link href="/" aria-label="Wasatch Cycle Works home"><Brand compact/></Link><span>PHONE SCANNER</span></header>
    <section className="phone-scanner-card"><p className="eyebrow">PAIRED BARCODE INPUT</p><h1>{phase === 'ended' ? 'Pairing ended' : title}</h1><p className={`phone-connection${phase === 'paired' && online ? ' is-connected' : ''}`} role="status"><i/>{message}</p>
      {last && <p className={last.ok ? 'barcode-tool-status' : 'barcode-tool-error'} role={last.ok ? 'status' : 'alert'}>{last.text}</p>}
      {phase === 'paired' && !available && <p className="barcode-tool-error">Open the paired laptop workspace and finish its current action to continue.</p>}
      {phase === 'paired' && visible && <BarcodeScanner key={scannerVersion} inline allowPhone={false} title="Scan a label for your laptop" disabled={!online || !available || !!pending} onScan={scan}/>}
      {pending && phase !== 'ended' && <div className="phone-pending-scan"><strong>Awaiting laptop confirmation</strong><p>{pending.barcode}</p><button className="barcode-tool-button" disabled={sending || !online} onClick={() => void deliver(pending).catch(error => setMessage(error instanceof Error ? error.message : 'Keep the laptop open and retry.'))}>{sending ? 'Waiting for confirmation…' : 'Retry same scan'}</button><small>Retries use the same scan ID so an accepted item is not added twice.</small></div>}
      {phase !== 'ended' && <><p className="phone-pair-note">Point at one printed barcode. After the laptop confirms, tap Start camera for the next item. Prices, checkout, receiving confirmation, and inventory adjustments stay on the laptop.</p><button className="phone-scan-end" onClick={async () => { setPhase('ended'); setAvailable(false); ended.current = true; setMessage('Disconnecting…'); await channel.current?.send({ kind: 'end', from: sender.current, to: host.current ?? undefined }).catch(() => {}); end('Phone disconnected. Open a new QR code on the laptop to reconnect.'); }}>Disconnect</button></>}
      {phase === 'ended' && <p className="phone-pair-note">On the laptop, choose Scan with phone to open a new QR code. Refreshing this phone page does not restore an old pairing.</p>}
    </section>
  </main>;
}
