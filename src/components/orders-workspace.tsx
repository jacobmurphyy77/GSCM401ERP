"use client";
import { useState } from "react";
import type { ReactNode } from "react";
import { deriveOrderTracking, type OrderTrackingData } from "@/src/lib/order-tracking";
import { CustomerOrderTracking } from "./customer-order-tracking";
import { Modal } from "./modal";
import { money } from "@/src/lib/storefront";

export type EmployeeOrder = Omit<OrderTrackingData,"sales_order_lines"> & {
  id: string; order_number: number; customer_id?: string | null; subtotal?: number | string; discount_amount?: number | string; tax_amount?: number | string;
  total: number | string; location_id: string; is_demo_payment?: boolean; stripe_payment_intent_id?: string | null;
  cancellation_requested_at?: string | null; cancellation_reason?: string | null; cancelled_at?: string | null; stripe_refund_id?: string | null;
  sales_order_lines?: { item_id: string; quantity: number; unit_price?: number | string; items?: {name: string; sku?: string} | null; reserved_quantity?: number; fulfilled_quantity?: number }[];
};
export type OrderAction = "fulfill" | "packed" | "in_transit" | "ready_for_pickup" | "collected";
type OrderNextAction = OrderAction | "cancel";
export type EmployeeLocation = { id: string; name: string; city: string; postal_code?: string };
export function canOfferPaidOrderCancellation(order: EmployeeOrder): boolean {
  return order.status === "confirmed" && order.payment_status === "paid" && order.fulfilled_at == null
    && order.is_demo_payment === true && String(order.stripe_payment_intent_id ?? "").startsWith("pi_")
    && (order.sales_order_lines ?? []).every(line => Number(line.fulfilled_quantity ?? 0) === 0);
}
export function orderNextStep(order: EmployeeOrder): { action: OrderNextAction | null; label: string } {
  const view=deriveOrderTracking(order);
  if(order.status==='cancelled'||order.payment_status==='refunded')return {action:null,label:'Retain this order for history and payment review'};
  if(order.cancellation_requested_at&&order.status!=='cancelled')return {action:'cancel',label:'Refund pending · retry cancellation'};

  if(order.status==='closed')return {action:null,label:order.payment_status==='paid'?'Complete — receipt, journey and returns remain available':'Closed — review stored receipt/payment information'};
  if(order.payment_status!=='paid')return {action:null,label:'Waiting for the customer to complete payment'};
  if(order.status==='placed')return {action:null,label:'Payment review — waiting for order confirmation'};
  if(view.phase==='complete')return {action:null,label:'Complete — receipt, journey and returns remain available'};
  if(view.phase==='exception')return {action:null,label:'Review the tracking exception before continuing'};
  if(view.hasBackorder)return {action:'fulfill',label:'Check stock & fulfill order'};
  if(view.phase==='ready')return {action:'collected',label:'Record collection'};
  if(view.phase==='in_transit')return {action:'ready_for_pickup',label:'Mark ready for pickup'};
  if(view.phase==='packed')return {action:'in_transit',label:'Record transfer to pickup store'};
  if(order.status==='fulfilled')return {action:'packed',label:'Mark packed'};
  return {action:'fulfill',label:'Pick & fulfill order'};
}

type ReceiptItem={id:string;name:string;sku:string};
type ReceiptCustomer={id:string;name:string;email:string};
type Props={orders:EmployeeOrder[];locations:EmployeeLocation[];items:ReceiptItem[];customers:ReceiptCustomer[];search?:string;busy:boolean;focusedOrderId?:string|null;onOpen:(id:string)=>void;onAdvance:(id:string,action:OrderAction)=>Promise<unknown>;onSendReceipt:(id:string)=>Promise<unknown>;onCancel:(id:string,reason:string)=>Promise<unknown>};
export function OrdersWorkspace({orders,locations,items,customers,search="",busy,focusedOrderId,onOpen,onAdvance,onSendReceipt,onCancel}:Props){
  const [filter,setFilter]=useState('all'),[limit,setLimit]=useState(20);
  const term=search.trim().toLowerCase();
  const searchable=(order:EmployeeOrder)=>{
    if(!term)return true;
    const location=locations.find(row=>row.id===order.location_id);
    const lineText=(order.sales_order_lines??[]).map(line=>{const item=items.find(row=>row.id===line.item_id);return `${line.items?.sku??item?.sku??''} ${line.items?.name??item?.name??''}`;}).join(' ');
    return `${order.order_number} ${location?.name??''} ${location?.city??''} ${lineText}`.toLowerCase().includes(term);
  };
  const selected=orders.filter(order=>searchable(order)&&(filter==='all'||(filter==='complete'?['closed','cancelled'].includes(order.status):deriveOrderTracking(order).phase===filter)));
  const focused=orders.find(order=>order.id===focusedOrderId);
  const pinned=!!focused&&!selected.some(order=>order.id===focused.id);
  if(pinned)selected.unshift(focused!);
  return <section className="panel order-workspace">
    <div className="panel-heading"><div><h2>Sales orders</h2><p>Follow every order from payment to collection. Orders stay in this workspace after each handoff.</p></div><label>Order stage<select value={filter} onChange={e=>{setFilter(e.target.value);setLimit(20);}}><option value="all">All orders & history</option><option value="preparing">Preparing</option><option value="backorder">Waiting for stock</option><option value="fulfilled">Items picked</option><option value="packed">Packed</option><option value="in_transit">To pickup store</option><option value="ready">Ready for pickup</option><option value="complete">Completed / cancelled</option></select></label></div>
    {pinned&&<p className="muted">Your current order stays pinned here as its stage changes. Clear the order context above to return to only this filter.</p>}
    <div className="order-work-list">{selected.slice(0,limit).map(order=>{
      const view=deriveOrderTracking(order),next=orderNextStep(order);
      const compact=['closed','cancelled'].includes(order.status)&&order.id!==focusedOrderId;
      return <article className={`order-work-card${compact?' is-archived':''}`} key={order.id} data-order-id={order.id}>
        <div className="order-work-summary"><div><div className="order-number-row"><button className="order-number-link" onClick={()=>onOpen(order.id)}>Order {order.order_number}</button>{order.payment_status==='unpaid'&&order.status==='placed'&&<span className="payment-pending">Payment pending</span>}</div><p>{locations.find(location=>location.id===order.location_id)?.name??'Pickup location'} · {money(order.total)}</p></div><div className="inline-actions"><span className={`order-work-status tone-${view.tone}`}>{view.title}</span>{compact&&<button className="secondary" onClick={()=>onOpen(order.id)}>View history</button>}</div></div>
        {!compact&&<><ol className="order-mini-journey" aria-label={`Order ${order.order_number} stages`}>{view.milestones.map(step=><li key={step.key} className={`is-${step.state}`} aria-current={step.state==='current'?'step':undefined}>{step.label}</li>)}</ol><div className="order-work-next"><p><span>Next step</span>{next.label}</p><div className="inline-actions"><button className="secondary" onClick={()=>onOpen(order.id)}>Open journey & actions</button>{next.action&&next.action!=="cancel"&&<button className="primary" disabled={busy} onClick={()=>void onAdvance(order.id,next.action as OrderAction)}>{next.label}</button>}{(next.action==="cancel"||canOfferPaidOrderCancellation(order))&&<PaidOrderCancellation order={order} busy={busy} onCancel={onCancel}/>}</div></div></>}
        <OrderReceipt order={order} items={items} customer={customers.find(row=>row.id===order.customer_id)} busy={busy} onSend={()=>onSendReceipt(order.id)}/>
      </article>;
    })}</div>
    {!selected.length&&<p className="empty-state">{term?'No orders match that order number, SKU, or location.':'No orders match this stage. Choose All orders & history to find previous handoffs.'}</p>}{selected.length>limit&&<button className="secondary" onClick={()=>setLimit(limit+20)}>Show more order history</button>}
  </section>;
}

function OrderReceipt({order,items,customer,busy,onSend}:{order:EmployeeOrder;items:ReceiptItem[];customer?:ReceiptCustomer;busy:boolean;onSend:()=>Promise<unknown>}){
  const paid=order.payment_status==='paid';
  return <details className="employee-order-receipt"><summary>View itemized receipt</summary><div className="receipt-content">
    <div className="receipt-heading"><div><strong>Receipt · Order {order.order_number}</strong><small>{customer?`${customer.name} · ${customer.email}`:'No customer email is attached'}</small></div><span className={paid?'receipt-paid':'receipt-unpaid'}>{paid?'Paid':'Payment pending'}</span></div>
    <div className="table-scroll"><table><thead><tr><th>SKU</th><th>Item</th><th>Qty</th><th>Unit price</th><th>Line total</th></tr></thead><tbody>{(order.sales_order_lines??[]).map(line=>{const item=items.find(row=>row.id===line.item_id);const unit=Number(line.unit_price??0);return <tr key={line.item_id}><td><code>{line.items?.sku??item?.sku??'—'}</code></td><td>{line.items?.name??item?.name??'Item'}</td><td>{line.quantity}</td><td>{money(unit)}</td><td>{money(unit*line.quantity)}</td></tr>;})}</tbody></table></div>
    <div className="receipt-totals"><span>Subtotal</span><b>{money(order.subtotal??0)}</b><span>Discount</span><b>−{money(order.discount_amount??0)}</b><span>Tax</span><b>{money(order.tax_amount??0)}</b><span>Total</span><b>{money(order.total)}</b></div>
    <div className="receipt-send"><button className="secondary" disabled={busy||!paid||!customer?.email} onClick={()=>void onSend()}>Send receipt to customer</button><small>{!paid?'Available after payment is received.':!customer?.email?'Add a customer email before sending.':`Sends a copy to ${customer.email}.`}</small></div>
  </div></details>;
}

function PaidOrderCancellation({order,busy,onCancel}:{order:EmployeeOrder;busy:boolean;onCancel:Props['onCancel']}) {
  const [open,setOpen]=useState(false),[reason,setReason]=useState("");
  const pending=Boolean(order.cancellation_requested_at);
  return <div className="paid-order-cancellation">
    <button className="secondary" disabled={busy} onClick={()=>setOpen(current=>!current)}>{open?"Close cancellation":pending?"Retry cancellation & refund":"Cancel order & refund"}</button>
    {open&&<div className="manual-adjustment-form"><p>This cancels the unpicked order and refunds {money(order.total)} through the Stripe sandbox. No real payment is returned.</p>
      <label>Cancellation reason<input required minLength={5} maxLength={300} value={reason} onChange={event=>setReason(event.target.value)} placeholder="For example: customer changed their mind"/></label>
      <button className="primary" disabled={busy||reason.trim().length<5} onClick={()=>void onCancel(order.id,reason.trim())}>{busy?"Processing refund…":"Confirm cancellation & refund"}</button>
    </div>}
  </div>;
}

export function OrderJourneyDrawer({order,locations,open,busy,feedback,onClose,onAdvance,onCancel,onNavigate,children}: {order:EmployeeOrder|null;locations:EmployeeLocation[];open:boolean;busy:boolean;feedback?:string;onClose:()=>void;onAdvance:Props['onAdvance'];onCancel:Props['onCancel'];onNavigate:(module:'inventory'|'mrp'|'purchasing'|'production'|'shipments'|'returns')=>void;children?:ReactNode}){
  const next=order?orderNextStep(order):null;
  return <Modal title={order?`Order ${order.order_number} · journey & actions`:'Order journey'} open={open&&!!order} onClose={onClose} wide>{order&&next&&<>{feedback&&<p className="notice" role="status">{feedback}</p>}<div className="order-action-panel"><div><p className="eyebrow">KEEP THE HANDOFF MOVING</p><h3>{next.label}</h3><p>Every update is saved to the same order. This panel stays open after you advance it.</p></div>{next.action&&next.action!=="cancel"&&<button className="primary" disabled={busy} onClick={()=>void onAdvance(order.id,next.action as OrderAction)}>{next.label}</button>}{(next.action==="cancel"||canOfferPaidOrderCancellation(order))&&<PaidOrderCancellation order={order} busy={busy} onCancel={onCancel}/>}{order.status==='fulfilled'&&['fulfilled','packed','in_transit'].includes(deriveOrderTracking(order).phase)&&<button className="secondary" disabled={busy} onClick={()=>void onAdvance(order.id,'ready_for_pickup')}>Already at pickup store · mark ready</button>}</div>{children}<CustomerOrderTracking order={order} location={locations.find(location=>location.id===order.location_id)}/><section><h3>Order items</h3>{order.sales_order_lines?.map(line=><p key={line.item_id}>{line.items?.name??line.item_id} · {line.quantity} ordered · {line.fulfilled_quantity??0} fulfilled</p>)}</section><div className="order-related-links"><span>Continue in another workspace</span>{(['inventory','mrp','purchasing','production','shipments','returns'] as const).map(module=><button className="secondary" key={module} onClick={()=>onNavigate(module)}>{module==='shipments'?'Tracking & handoff':module==='mrp'?'MRP':module[0].toUpperCase()+module.slice(1)} →</button>)}</div></>}</Modal>;
}
