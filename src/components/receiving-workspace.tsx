"use client";

import { useMemo, useRef, useState } from "react";
import { BarcodeScanner } from "./barcode-tools";
import { findBarcodeItem, type BarcodeItem } from "@/src/lib/barcodes";
import { receiptQuantity } from "@/src/lib/receiving";
import { checkoutAttempt } from "@/src/lib/checkout";

type Row=Record<string,unknown>;
type Item=BarcodeItem;
type Location={id:string;name:string};
type Supplier={id:string;name:string};
type Employee={id:string;display_name:string};

export function ReceivingWorkspace({orders,items,locations,suppliers,employees,employeeId,busy,onReceive,onView}:{
  orders:Row[];items:Item[];locations:Location[];suppliers:Supplier[];employees:Employee[];employeeId:string;busy:boolean;
  onReceive:(orderId:string,lines:{item_id:string;quantity:number;confirmed:true}[],requestId:string)=>Promise<boolean>;
  onView:(orderId:string)=>void;
}){
  if(!orders.length)return <section className="panel"><div className="panel-heading"><div><h2>Purchase order deliveries</h2><p>Confirm delivered quantities before inventory is updated.</p></div></div><div className="empty-state">No purchase orders match this view.</div></section>;
  return <section className="panel receiving-workspace"><div className="panel-heading"><div><p className="eyebrow">INVENTORY INTAKE</p><h2>Purchase order deliveries</h2><p>Every purchase order is listed here. Enter and confirm each delivered item quantity before posting it to inventory.</p></div></div>
    <div className="receiving-list">{orders.map(order=><ReceivingOrder key={String(order.id)} order={order} employeeId={employeeId} items={items} location={locations.find(row=>row.id===order.location_id)} supplier={suppliers.find(row=>row.id===order.supplier_id)} employee={employees.find(row=>row.id===order.created_by)} busy={busy} onReceive={onReceive} onView={onView}/>)}</div>
  </section>;
}

function ReceivingOrder({order,items,location,supplier,employee,employeeId,busy,onReceive,onView}:{
  order:Row;items:Item[];location?:Location;supplier?:Supplier;employee?:Employee;employeeId:string;busy:boolean;
  onReceive:(orderId:string,lines:{item_id:string;quantity:number;confirmed:true}[],requestId:string)=>Promise<boolean>;
  onView:(orderId:string)=>void;
}){
  const lines=useMemo(()=>(order.purchase_order_lines as Row[]|undefined)??[],[order.purchase_order_lines]);
  const [quantities,setQuantities]=useState<Record<string,string>>({});
  const [confirmed,setConfirmed]=useState<Record<string,boolean>>({});
  const [scanNotice,setScanNotice]=useState("");
  const attempt=useRef<string|null>(null);
  const open=!['received','closed','cancelled'].includes(String(order.status));
  const draft=useMemo(()=>lines.map(line=>{
    const itemId=String(line.item_id),remaining=Math.max(0,Number(line.quantity_ordered)-Number(line.quantity_received));
    return {item_id:itemId,...receiptQuantity(quantities[itemId]??'',remaining),remaining,confirmed:confirmed[itemId]===true};
  }),[lines,quantities,confirmed]);
  const selections=draft.filter(line=>line.quantity>0);
  const canPost=open&&!draft.some(line=>line.error)&&selections.length>0&&selections.every(line=>line.confirmed);
  function scanItem(value:string){
    if(busy||!open)throw new Error("This purchase order is not available for receiving right now.");
    const item=findBarcodeItem(items,value);
    if(!item)throw new Error("No unique inventory item matches this barcode. Check the printed value or refresh data.");
    const line=lines.find(row=>row.item_id===item.id);
    if(!line)throw new Error(`${item.name} is not on PO-${String(order.po_number)}. Open the matching purchase order instead.`);
    const remaining=Math.max(0,Number(line.quantity_ordered)-Number(line.quantity_received));
    const entered=receiptQuantity(quantities[item.id]??'',remaining);
    if(entered.error)throw new Error(`Correct the entered quantity for ${item.name} before scanning another unit.`);
    const current=entered.quantity;
    if(current>=remaining)throw new Error(`All outstanding units of ${item.name} are already in this receipt or were previously received.`);
    const quantity=current+1;
    setQuantities(draft=>({...draft,[item.id]:String(quantity)}));
    setConfirmed(draft=>({...draft,[item.id]:false}));
    setScanNotice(`${item.name}: ${quantity} ${quantity===1?'unit':'units'} in this receipt draft. Confirm the quantity before posting; inventory has not changed.`);
  }
  async function submit(){
    if(!canPost)return;
    const postedLines=selections.map(line=>({item_id:line.item_id,quantity:line.quantity,confirmed:true as const})).sort((a,b)=>a.item_id.localeCompare(b.item_id));
    const key=`wcw-receipt-${employeeId}-${order.id}`;
    let saved=attempt.current;
    try{saved??=localStorage.getItem(key);}catch{/* Storage is optional. */}
    const next=checkoutAttempt(saved,JSON.stringify([order.id,postedLines]),()=>crypto.randomUUID());
    attempt.current=JSON.stringify(next);
    try{localStorage.setItem(key,attempt.current);}catch{/* The in-memory ID still protects retries. */}
    const posted=await onReceive(String(order.id),postedLines,next.requestId);
    if(!posted)return;
    setQuantities({});setConfirmed({});setScanNotice("");
    attempt.current=null;try{localStorage.removeItem(key);}catch{/* Storage is optional. */}
  }
  return <details className="receiving-order" open={open}><summary><div><strong>PO-{String(order.po_number)}</strong><span>{supplier?.name??'Supplier'} · {location?.name??'Inventory location'}</span></div><div><span className={`receiving-status status-${String(order.status)}`}>{String(order.status).replaceAll('_',' ')}</span><small>Created by {employee?.display_name||'System / imported record'}</small></div></summary>
    <div className="receiving-order-body"><div className="receiving-meta"><span>Ordered {String(order.ordered_at??'—')}</span><span>Expected {String(order.expected_at??'—')}</span><button className="link-button" onClick={()=>onView(String(order.id))}>View purchase order</button></div>
      {open&&<div className="workspace-tools"><BarcodeScanner onScan={scanItem} title={`Scan to receive · PO-${String(order.po_number)}`} buttonLabel="Scan items for this PO" disabled={busy}/><p className="muted">Each scan adds one unit to this receipt draft. Review and confirm quantities before posting.</p></div>}
      {scanNotice&&<p className="barcode-tool-status" role="status">{scanNotice}</p>}
      <div className="table-scroll"><table><thead><tr><th>SKU / item</th><th>Ordered</th><th>Previously received</th><th>Outstanding</th><th>Received now</th><th>Quantity confirmation</th></tr></thead><tbody>{lines.map(line=>{
        const item=items.find(row=>row.id===line.item_id),itemId=String(line.item_id),remaining=Math.max(0,Number(line.quantity_ordered)-Number(line.quantity_received));
        const parsed=receiptQuantity(quantities[itemId]??'',remaining),entered=parsed.quantity;
        return <tr key={String(line.id??itemId)}><td><strong>{item?.sku??'—'}</strong><small>{item?.name??'Item'}</small></td><td>{String(line.quantity_ordered)}</td><td>{String(line.quantity_received)}</td><td>{remaining}</td><td>{open&&remaining>0?<input aria-label={`Received now for ${item?.name??itemId}`} type="number" min="0" max={remaining} step="1" aria-invalid={Boolean(parsed.error)} value={quantities[itemId]??''} onChange={event=>{setQuantities(current=>({...current,[itemId]:event.target.value}));setConfirmed(current=>({...current,[itemId]:false}));}} placeholder="0"/>:'—'}{parsed.error&&<small className="barcode-tool-error" role="alert">{parsed.error}</small>}</td><td>{open&&remaining>0?<label className="quantity-confirm"><input type="checkbox" disabled={!entered||Boolean(parsed.error)} checked={confirmed[itemId]??false} onChange={event=>setConfirmed(current=>({...current,[itemId]:event.target.checked}))}/><span>I confirm {entered||'this'} {entered===1?'unit':'units'}</span></label>:<span className="received-complete">Complete</span>}</td></tr>;
      })}</tbody></table></div>
      {open?<div className="receiving-approval"><p><strong>Inventory changes only after submission.</strong> Every entered line must be checked above.</p><button className="primary" disabled={busy||!canPost} onClick={()=>void submit()}>{busy?'Posting receipt…':'Post confirmed receipt'}</button></div>:<p className="receiving-closed">This purchase order has no quantities available to receive.</p>}
    </div>
  </details>;
}
