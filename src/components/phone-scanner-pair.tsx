"use client";
import { useEffect, useRef, useState } from 'react';
import { Modal } from './modal';
import { PhonePairQR } from './phone-pair-qr';
import { createScanPair, scanPairLink, ScanInbox, type ScanPair, type ScanMessage } from '@/src/lib/phone-scanner';
import { openPhoneChannel, type PhoneChannel } from '@/src/lib/phone-scan-channel';
let endPreviousHost: (() => void) | null = null;

export function PhoneScannerPair({ onScan, title, disabled }: { onScan: (barcode: string) => void | Promise<void>; title: string; disabled: boolean }) {
  const [open, setOpen] = useState(false), [pair, setPair] = useState<ScanPair | null>(null), [link, setLink] = useState('');
  const [connected, setConnected] = useState(false), [paired, setPaired] = useState(false), [notice, setNotice] = useState(''), [last, setLast] = useState(''), [phoneOnline, setPhoneOnline] = useState(false);
  const apply = useRef(onScan), blocked = useRef(disabled), channel = useRef<PhoneChannel | null>(null), peer = useRef<string | null>(null), owner = useRef('');
  const phoneSeen = useRef(0), ownEnd = useRef<(() => void) | null>(null);
  const generation = useRef(0), element = useRef<HTMLSpanElement>(null), endCurrent = useRef<() => void>(() => {});
  useEffect(() => { apply.current = onScan; blocked.current = disabled; }, [onScan, disabled]);
  function stop(text = 'Phone disconnected.') {
    if (endPreviousHost === ownEnd.current) endPreviousHost = null;
    generation.current++; const transport = channel.current; channel.current = null;
    if (transport) { void transport.send({ kind: 'end', from: owner.current, to: peer.current ?? undefined, text }).catch(() => {}).finally(() => transport.close()); }
    peer.current = null; setPair(null); setLink(''); setPaired(false); setConnected(false); setOpen(false); setNotice(text);
  }
  endCurrent.current = () => stop('A new scanner session started on this laptop.');
  useEffect(() => () => { if (endPreviousHost === ownEnd.current) endPreviousHost = null; generation.current++; const transport = channel.current; channel.current = null; if (transport) void transport.send({ kind: 'end', from: owner.current, to: peer.current ?? undefined, text: 'The laptop left this workspace.' }).catch(() => {}).finally(() => transport.close()); }, []);
  useEffect(() => {
    if (!pair) return;
    const timeout = setTimeout(() => stop('Pairing expired. Connect your phone again.'), Math.max(0, pair.expires - Date.now()));
    const tick = setInterval(() => { setPhoneOnline(Date.now() - phoneSeen.current < 25000); if (channel.current && peer.current) void channel.current.send({ kind: 'ping', from: owner.current, to: peer.current, available: !document.hidden && !blocked.current }).catch(() => {}); }, 8000);
    return () => { clearTimeout(timeout); clearInterval(tick); };
  }, [pair]);
  async function start() {
    endPreviousHost?.(); const endThis = () => endCurrent.current(); ownEnd.current = endThis; endPreviousHost = endThis;
    const version = ++generation.current, next = createScanPair(), inbox = new ScanInbox(); owner.current = crypto.randomUUID(); peer.current = null;
    setPair(next); setLink(scanPairLink(next, window.location.origin, process.env.NEXT_PUBLIC_BASE_PATH || '')); setOpen(true); setPaired(false); setConnected(false); setLast(''); setNotice('Connecting to the scan relay…');
    try {
      const transport = await openPhoneChannel(next, async (message: ScanMessage) => {
        if (version !== generation.current || message.from === owner.current || message.to && message.to !== owner.current) return;
        if (message.kind === 'hello') {
          if (peer.current && peer.current !== message.from) { await channel.current?.send({ kind: 'end', from: owner.current, to: message.from, text: 'Another phone is already paired. Start a new session on the laptop.' }); return; }
          peer.current = message.from; phoneSeen.current = Date.now(); setPhoneOnline(true); setPaired(true); setOpen(false); setNotice('Phone connected. Scans will appear in this workspace.');
          await channel.current?.send({ kind: 'ready', from: owner.current, to: message.from, title, available: !document.hidden && !blocked.current });
        }
        if (message.kind === 'ping' && message.from === peer.current) { phoneSeen.current = Date.now(); setPhoneOnline(true); }
        if (message.kind === 'scan' && message.from === peer.current && message.id && message.barcode) {
          const reply = await inbox.accept(message.id, message.barcode, async value => {
            if (version !== generation.current || Date.now() >= next.expires) throw new Error('This pairing session has ended.');
            if (blocked.current || document.hidden || !element.current?.getClientRects().length) throw new Error('Open the paired laptop workspace and finish its current action before scanning.');
            await apply.current(value);
            // Give React the next task to publish input state before another barcode can be applied.
            await new Promise(resolve => setTimeout(resolve, 0));
          });
          if (version !== generation.current) return;
          setLast(reply.text); await channel.current?.send({ kind: 'ack', from: owner.current, to: message.from, id: message.id, ...reply });
        }
        if (message.kind === 'end' && message.from === peer.current) stop('Phone disconnected.');
      }, ready => { if (version === generation.current) { setConnected(ready); if (!ready) setNotice('Connection interrupted. Keep this workspace open; scans wait for confirmation.'); } });
      if (version !== generation.current) { transport.close(); return; } channel.current = transport; setNotice('Open your phone’s Camera app and scan the QR code.');
    } catch { if (version === generation.current) setNotice('The phone relay could not connect. Disconnect and try again, or use this device’s camera.'); }
  }
  return <span className="phone-scan-host" ref={element}>
    {!pair ? <button type="button" className="barcode-tool-button phone-scan-button" disabled={disabled} onClick={() => void start()}>Scan with phone</button> : <><button type="button" className={`barcode-tool-button phone-scan-button${paired && connected && phoneOnline ? ' phone-scan-connected' : ''}`} onClick={() => setOpen(true)}>{paired ? connected && phoneOnline ? 'Phone connected' : 'Phone reconnecting…' : 'Show phone QR'}</button><button type="button" className="phone-scan-end" onClick={() => stop()}>Disconnect phone</button></>}
    {last && <span className="phone-scan-last" role="status">{last}</span>}
    <Modal title="Scan with your phone" open={open} onClose={() => paired ? setOpen(false) : stop()}>
      <div className="phone-pair-panel"><p className="phone-scan-context">{title}</p><p>Open your phone’s Camera app and scan this QR code. On the phone, tap <strong>Start camera</strong> and scan a product label. Its barcode will appear on this laptop.</p>
        {pair && !paired && <PhonePairQR value={link}/>}<p className="barcode-tool-status" role="status">{notice}</p>
        {!paired && <button type="button" className="barcode-tool-button" disabled={!link || !connected} onClick={async () => { try { await navigator.clipboard.writeText(link); setNotice('Phone link copied. Open it on the phone you want to pair.'); } catch { setNotice('Copy was unavailable. Scan the QR code with your phone camera.'); } }}>Copy phone link</button>}
        <p className="phone-pair-note">One phone · expires after 10 minutes. Keep this laptop on the paired workspace. Receiving and adjustments still require their normal confirmation.</p>
        <button type="button" className="phone-scan-end" onClick={() => stop()}>End pairing</button>
      </div>
    </Modal>
  </span>;
}
