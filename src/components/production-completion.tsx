"use client";
import { useState } from "react";

export function ProductionCompletion({workNumber,started,busy,onComplete}:{workNumber:string;started:number;busy:boolean;onComplete:(good:number,scrap:number,reason:string)=>Promise<boolean>}){
  const[good,setGood]=useState(String(started)),[reason,setReason]=useState("");
  const quantity=Number(good),valid=good.trim()!==""&&Number.isSafeInteger(quantity)&&quantity>=0&&quantity<=started;
  const scrap=valid?started-quantity:0;
  return <details className="production-result"><summary>Record result for WO-{workNumber}</summary><div className="inline-form">
    <label>Good units<input aria-label={`Good units for WO-${workNumber}`} type="number" min="0" max={started} step="1" value={good} onChange={event=>setGood(event.target.value)}/></label>
    <p>{valid?`${scrap} scrapped of ${started} started`:`Enter a whole quantity from 0 to ${started}.`}</p>
    {scrap>0&&<label>Scrap reason<input aria-label={`Scrap reason for WO-${workNumber}`} required value={reason} onChange={event=>setReason(event.target.value)}/></label>}
    <button className="primary" disabled={busy||!valid||(scrap>0&&!reason.trim())} onClick={()=>void onComplete(quantity,scrap,reason.trim())}>Complete WO-{workNumber}</button>
  </div><p className="footnote">All started units must be accounted for. Units not recorded as good are scrap. This result applies only to this work order.</p></details>;
}
