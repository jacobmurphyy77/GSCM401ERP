"use client";

import { FormEvent, useRef, useState } from "react";
import { checkoutAttempt } from "@/src/lib/checkout";
import { purchaseLines, type PurchaseLineDraft } from "@/src/lib/purchasing";
import { money } from "@/src/lib/storefront";

type Item={id:string;name:string;sku:string;standard_cost:number;supplier_id?:string;item_type:string;compatible_bike_id?:string|null;component_family?:string|null};
export type PurchaseSubmission={supplierId:string;warehouseId:string;lines:{item_id:string;quantity:number;unit_cost:number}[];requestId:string};
const blank=():PurchaseLineDraft=>({itemId:"",quantity:"1",unitCost:""});

export function PurchaseOrderForm({items,suppliers,warehouses,employeeId,initialSupplier,initialWarehouse,initialItem,initialQuantity,linkedOrder,busy,onCreate}:{
  items:Item[];suppliers:{id:string;name:string}[];warehouses:{id:string;name:string}[];employeeId:string;
  initialSupplier:string;initialWarehouse:string;initialItem?:string;initialQuantity?:number;linkedOrder?:string;busy:boolean;
  onCreate:(draft:PurchaseSubmission)=>Promise<boolean>;
}){
  const initial=items.find(item=>item.id===initialItem);
  const[supplierId,setSupplier]=useState(initialSupplier),[warehouseId,setWarehouse]=useState(initialWarehouse);
  const[rows,setRows]=useState<PurchaseLineDraft[]>(()=>[initial?{itemId:initial.id,quantity:String(initialQuantity??1),unitCost:Number(initial.standard_cost).toFixed(2)}:blank()]);
  const[error,setError]=useState("");const attempt=useRef<string|null>(null);const supplierTouched=useRef(false);
  const families=new Set(items.filter(item=>item.compatible_bike_id).map(item=>item.component_family));
  const historical=(item:Item)=>!item.compatible_bike_id&&families.has(item.component_family);
  const parts=items.filter(item=>item.item_type==='component'&&(item.compatible_bike_id||!families.has(item.component_family)||item.id===initialItem));
  let total:number|null=null;try{total=purchaseLines(rows).total;}catch{/* Incomplete drafts have no final total yet. */}
  const edit=(index:number,change:Partial<PurchaseLineDraft>)=>{setRows(current=>current.map((row,i)=>i===index?{...row,...change}:row));setError("");};
  async function submit(event:FormEvent){
    event.preventDefault();if(busy)return;setError("");
    try{
      if(!supplierId||!warehouseId)throw new Error("Choose a supplier and receiving warehouse.");
      const prepared=purchaseLines(rows);const key=`wcw-purchase-request-${employeeId}`;let saved=attempt.current;
      try{saved??=localStorage.getItem(key);}catch{/* Storage is optional. */}
      const next=checkoutAttempt(saved,JSON.stringify([supplierId,warehouseId,linkedOrder??'',[...prepared.lines].sort((a,b)=>a.item_id.localeCompare(b.item_id))]),()=>crypto.randomUUID());
      attempt.current=JSON.stringify(next);try{localStorage.setItem(key,attempt.current);}catch{/* In-memory retry protection remains. */}
      if(!await onCreate({supplierId,warehouseId,lines:prepared.lines,requestId:next.requestId}))return;
      setRows([blank()]);attempt.current=null;try{localStorage.removeItem(key);}catch{/* Storage is optional. */}
    }catch(failure){setError(failure instanceof Error?failure.message:"The purchase draft could not be submitted.");}
  }
  return <form className="panel purchase-order-form" onSubmit={submit}>
    <div className="panel-heading"><div><h2>Create purchase order</h2><p>Choose parts, enter the supplier’s quoted unit costs, then review the total. Inventory changes when the delivery is received.</p></div></div>
    {linkedOrder&&<p className="notice">This purchase will be linked to the selected customer order.</p>}
    {initial&&historical(initial)&&<p className="notice">This historical part belongs to an older saved recipe. Keep its stock separate from the bike-specific replacements.</p>}
    <fieldset disabled={busy} style={{border:0,padding:0,margin:0}}><legend className="sr-only">Purchase order draft</legend>
      <div className="split-grid"><label>Supplier<select required value={supplierId} onChange={event=>{supplierTouched.current=true;setSupplier(event.target.value);}}><option value="">Choose supplier</option>{suppliers.map(supplier=><option key={supplier.id} value={supplier.id}>{supplier.name}</option>)}</select></label><label>Receiving warehouse<select required value={warehouseId} onChange={event=>setWarehouse(event.target.value)}><option value="">Choose warehouse</option>{warehouses.map(warehouse=><option key={warehouse.id} value={warehouse.id}>{warehouse.name}</option>)}</select></label></div>
      {rows.map((row,index)=><div className="purchase-draft-line" key={index}><label>Part {index+1}<select required aria-label={`PO part for line ${index+1}`} value={row.itemId} onChange={event=>{const item=parts.find(item=>item.id===event.target.value);edit(index,{itemId:event.target.value,unitCost:item?Number(item.standard_cost).toFixed(2):''});if(!supplierTouched.current&&rows.length===1&&item?.supplier_id)setSupplier(item.supplier_id);}}><option value="">Choose bike-specific part</option>{parts.map(item=><option key={item.id} value={item.id} disabled={rows.some((selected,i)=>i!==index&&selected.itemId===item.id)}>{item.name} · {item.sku}</option>)}</select></label><label>Quantity<input required aria-label={`PO quantity for line ${index+1}`} type="number" min="1" step="1" value={row.quantity} onChange={event=>edit(index,{quantity:event.target.value})}/></label><label>Unit cost<input required aria-label={`PO unit cost for line ${index+1}`} type="number" min="0" step="0.01" value={row.unitCost} onChange={event=>edit(index,{unitCost:event.target.value})}/></label><button type="button" className="secondary" disabled={rows.length===1} aria-label={`Remove PO line ${index+1}`} onClick={()=>setRows(current=>current.filter((_,i)=>i!==index))}>Remove</button></div>)}
      <div className="workspace-tools"><button className="secondary" type="button" disabled={rows.length>=100} onClick={()=>setRows(current=>[...current,blank()])}>Add another part</button><strong>PO total: {total===null?'—':money(total)}</strong></div>
      {error&&<p className="notice" role="alert">{error}</p>}
      <button type="submit" className="primary">{busy?'Creating purchase order…':'Create purchase order'}</button>
    </fieldset>
  </form>;
}
