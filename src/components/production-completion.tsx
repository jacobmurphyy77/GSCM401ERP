"use client";
import { useState } from "react";

export const qualityReasons = [
  ["COSMETIC_DAMAGE","Cosmetic damage"],["COMPONENT_DEFECT","Component defect"],["ASSEMBLY_ERROR","Assembly error"],
  ["FAILED_INSPECTION","Failed inspection"],["REWORK_REQUIRED","Rework required"],["OTHER","Other"],
] as const;

export function ProductionCompletion({workNumber,started,busy,onComplete}:{workNumber:string;started:number;busy:boolean;onComplete:(good:number,scrap:number,reworked:number,reasonCode:string,reason:string)=>Promise<boolean>}){
  const[good,setGood]=useState(String(started)),[reworked,setReworked]=useState("0"),[reasonCode,setReasonCode]=useState(""),[reason,setReason]=useState("");
  const goodQuantity=Number(good),reworkedQuantity=Number(reworked);
  const valid=good.trim()!==""&&reworked.trim()!==""&&Number.isSafeInteger(goodQuantity)&&Number.isSafeInteger(reworkedQuantity)&&goodQuantity>=0&&reworkedQuantity>=0&&goodQuantity+reworkedQuantity<=started;
  const scrap=valid?started-goodQuantity-reworkedQuantity:0,hasQualityLoss=scrap+reworkedQuantity>0;
  return <details className="production-result"><summary>Record result for WO-{workNumber}</summary><div className="inline-form">
    <label>Good units<input aria-label={`Good units for WO-${workNumber}`} type="number" min="0" max={started} step="1" value={good} onChange={event=>setGood(event.target.value)}/></label>
    <label>Reworked units<input aria-label={`Reworked units for WO-${workNumber}`} type="number" min="0" max={started} step="1" value={reworked} onChange={event=>setReworked(event.target.value)}/></label>
    <p>{valid?`${goodQuantity} good · ${scrap} scrapped · ${reworkedQuantity} reworked = ${started} started`:`Good plus reworked must be whole units no greater than ${started}; the remainder is scrap.`}</p>
    {hasQualityLoss&&<><label>Quality reason code<select aria-label={`Quality reason code for WO-${workNumber}`} required value={reasonCode} onChange={event=>setReasonCode(event.target.value)}><option value="">Choose reason</option>{qualityReasons.map(([value,name])=><option key={value} value={value}>{name}</option>)}</select></label><label>Quality details<textarea aria-label={`Quality details for WO-${workNumber}`} value={reason} maxLength={1000} onChange={event=>setReason(event.target.value)}/></label></>}
    <button className="primary" disabled={busy||!valid||(hasQualityLoss&&!reasonCode)} onClick={()=>void onComplete(goodQuantity,scrap,reworkedQuantity,reasonCode,reason.trim())}>Complete WO-{workNumber}</button>
  </div><p className="footnote">All started units must be accounted for as good, scrapped, or reworked. Finished inventory receives good units only.</p></details>;
}
