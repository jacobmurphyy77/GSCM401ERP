"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import type { SupabaseClient } from "@supabase/supabase-js";
import { checkoutAttempt, checkoutFingerprint } from "@/src/lib/checkout";

type Line = { item_id: string; quantity: number };
type Pending = { id: string; order_number: number; location_id: string; customer_id: string | null; discount_code: string | null; checkout_request_id: string; stripe_checkout_session_id: string | null; sales_order_lines: Line[] };
type Reply = { url?: string; session_id?: string; paid?: boolean; cancelled?: boolean; order_id?: string; request_id?: string; order_number?: number; total?: number };

export function PosPayment({ supabase, employeeId, locationId, customerId, lines, discountCode, onPaid, blockedReason = '' }: {
  supabase: SupabaseClient; employeeId: string; locationId: string; customerId: string; lines: Line[]; discountCode: string;
  onPaid: (orderId: string) => Promise<void>;
  blockedReason?: string;
}) {
  const [pending, setPending] = useState<Pending[]>([]);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const [ready, setReady] = useState(false);
  const inProgress = useRef(false);
  const handledReturn = useRef("");
  const attemptMemory = useRef<string | null>(null);
  const paidCallback = useRef(onPaid);
  useEffect(() => { paidCallback.current = onPaid; }, [onPaid]);
  const storageKey = `wcw-pos-payment-${employeeId}`;

  const load = useCallback(async () => {
    const { data, error } = await supabase.from("sales_orders")
      .select("id,order_number,location_id,customer_id,discount_code,checkout_request_id,stripe_checkout_session_id,sales_order_lines(item_id,quantity)")
      .eq("created_by", employeeId).eq("checkout_channel", "pos").eq("status", "placed").eq("payment_status", "unpaid").order("created_at", { ascending: false });
    if (error) {
      setReady(false);
      setMessage("Stripe POS could not load. Its database update may still be pending; refresh before taking a payment.");
      return;
    }
    setReady(true); setPending((data ?? []) as Pending[]);
  }, [supabase, employeeId]);

  function forget(requestId: string | undefined) {
    if (!requestId) return;
    let saved = attemptMemory.current;
    try { saved ??= localStorage.getItem(storageKey); } catch { /* Server orders remain recoverable. */ }
    try {
      if (JSON.parse(saved ?? "null")?.requestId === requestId) {
        attemptMemory.current = null;
        try { localStorage.removeItem(storageKey); } catch { /* Storage is optional. */ }
      }
    } catch { /* An invalid attempt will be replaced next time. */ }
  }

  async function invoke(body: Record<string, unknown>): Promise<Reply> {
    const { data, error } = await supabase.functions.invoke("pos-checkout", { body });
    let failure = data;
    if (error?.context instanceof Response) {
      try { failure = await error.context.json(); } catch { /* Use actionable fallback. */ }
    }
    if (error || !data || data.error) {
      if (failure?.reset_request) forget(String(body.request_id ?? ""));
      throw new Error(failure?.error ?? "Stripe POS could not be reached. No sale was completed. Refresh to resume a saved payment; the Supabase function may still need deployment.");
    }
    return data;
  }

  async function accept(result: Reply) {
    if (!result.paid || !result.order_id) throw new Error("Payment is not complete. Resume the saved checkout or cancel it.");
    // Receipt display is a separate read after verified database posting.
    forget(result.request_id);
    await paidCallback.current(result.order_id);
    setMessage(`Stripe test payment verified for sale ${result.order_number}. No real money was charged.`);
    await load();
  }

  async function run(action: () => Promise<void>) {
    if (inProgress.current) return;
    inProgress.current = true; setBusy(true); setMessage("");
    try { await action(); }
    catch (error) { setMessage(error instanceof Error ? error.message : "Payment could not finish. Check the saved checkout before retrying."); await load(); }
    finally { inProgress.current = false; setBusy(false); }
  }

  useEffect(() => {
    void load();
    const focus = () => { void load(); };
    window.addEventListener("focus", focus);
    return () => window.removeEventListener("focus", focus);
  }, [load]);

  useEffect(() => {
    const query = new URLSearchParams(window.location.search);
    const outcome = query.get("pos_checkout"), sessionId = query.get("session_id");
    if (!["success", "cancelled"].includes(outcome ?? "") || !sessionId || handledReturn.current === sessionId) return;
    handledReturn.current = sessionId;
    void run(async () => {
      const result = await invoke({ action: outcome === "cancelled" ? "cancel" : "verify", session_id: sessionId });
      if (result.paid) await accept(result);
      else if (result.cancelled) { forget(result.request_id); setMessage("Payment cancelled. The stock hold was released and no sale was posted."); await load(); }
      else throw new Error("Payment is not complete. Resume or check the saved checkout below.");
      query.delete("pos_checkout"); query.delete("session_id");
      window.history.replaceState({}, "", `${window.location.pathname}${query.size ? `?${query}` : ""}${window.location.hash}`);
    });
    // Each Stripe return is handled once. The callback ref keeps receipt state current.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [employeeId]);

  async function create(order?: Pending) {
    if (!order && blockedReason) throw new Error(blockedReason);
    const code = discountCode.trim().toUpperCase() || null;
    let requestId = order?.checkout_request_id;
    if (!order) {
      let saved = attemptMemory.current;
      try { saved ??= localStorage.getItem(storageKey); } catch { /* Storage is optional. */ }
      const fingerprint = checkoutFingerprint(`${employeeId}:pos:${customerId || "guest"}`, locationId, lines, code);
      const attempt = checkoutAttempt(saved, fingerprint, () => crypto.randomUUID());
      requestId = attempt.requestId; attemptMemory.current = JSON.stringify(attempt);
      try { localStorage.setItem(storageKey, attemptMemory.current); } catch { /* Resume from server order list. */ }
    }
    return invoke({ action: "create", request_id: requestId, location_id: order?.location_id ?? locationId,
      customer_id: order ? order.customer_id : customerId || null, discount_code: order ? order.discount_code : code,
      lines: order ? order.sales_order_lines.map(({ item_id, quantity }) => ({ item_id, quantity })) : lines });
  }

  async function open(order?: Pending) {
    const result = await create(order);
    if (!result.url) throw new Error("Stripe did not return a payment page. Resume the saved checkout.");
    const url = new URL(result.url);
    const isReturn = url.origin === window.location.origin && url.pathname === window.location.pathname;
    if ((url.protocol !== "https:" && !isReturn) || (url.hostname !== "checkout.stripe.com" && !isReturn)) throw new Error("An unexpected payment destination was blocked.");
    window.location.assign(url.href);
  }

  async function act(order: Pending, action: "verify" | "cancel") {
    let sessionId = order.stripe_checkout_session_id;
    if (!sessionId) {
      const recovered = await create(order);
      sessionId = recovered.session_id ?? (recovered.url ? new URL(recovered.url).searchParams.get("session_id") : null);
    }
    if (!sessionId) throw new Error("Payment session could not be recovered. Resume this sale before trying again.");
    const result = await invoke({ action, session_id: sessionId });
    if (result.paid) await accept(result);
    else if (result.cancelled) { forget(order.checkout_request_id); setMessage("Payment cancelled. The stock hold was released and no sale was posted."); await load(); }
    else setMessage("Stripe has not confirmed payment. Resume checkout to enter a test card.");
  }

  return <section className="pos-payment" aria-label="POS payment">
    <p className="footnote">Stripe test payment is required. Stock is held during checkout; the sale and receipt post after payment is verified. No real money is charged.</p>
    {blockedReason && lines.length > 0 && <p className="pos-stock-warning" role="status">{blockedReason} No new payment can start until the items are ready. Existing payment holds can still be resumed below.</p>}
    <button className="primary full" disabled={busy || !ready || !locationId || !lines.length || !!blockedReason} onClick={() => void run(() => open())}>{busy ? "Checking payment…" : "Pay with Stripe (test)"}</button>
    {message && <p className="notice" role="status">{message}</p>}
    {!ready && <button className="secondary" disabled={busy} onClick={() => void load()}>Retry payment setup</button>}
    {pending.length > 0 && <div className="pos-pending"><h3>Unfinished POS payments</h3><p className="footnote">Resume, verify or cancel a saved payment before starting it again. Closing Stripe does not complete a sale.</p>{pending.map(order => <article className="record-row" key={order.id}><div><strong>Sale {order.order_number}</strong><span>Awaiting test payment · stock held</span></div><div className="workspace-tools"><button className="secondary" disabled={busy} onClick={() => void run(() => open(order))}>Resume payment</button><button className="secondary" disabled={busy} onClick={() => void run(() => act(order, "verify"))}>Check payment</button><button className="secondary" disabled={busy} onClick={() => void run(() => act(order, "cancel"))}>Cancel payment</button></div></article>)}</div>}
  </section>;
}
