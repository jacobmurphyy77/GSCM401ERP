"use client";

import { useEffect, useMemo, useState } from "react";
import { ProductionCompletion } from "./production-completion";

export type ProductionNote = { id: string; production_order_id: string; note: string; created_by: string | null; created_at: string };
export type ProductionOrder = Record<string, unknown> & {
  id: string; work_number: number | string; item_id: string; location_id: string; status: string;
  quantity_started: number | string; quantity_good: number | string; quantity_scrapped: number | string; quantity_reworked: number | string;
  started_at: string | null; finished_at: string | null; scheduled_finish_at: string | null; created_at: string;
  quality_reason_code: string | null; quality_reason: string | null; rolled_up_cost: number | string; is_demo_history: boolean;
};

const money = (value: unknown) => new Intl.NumberFormat("en-US", { style: "currency", currency: "USD" }).format(Number(value ?? 0));
const words = (value: unknown) => String(value ?? "—").replaceAll("_", " ").toLowerCase();
const dateTime = (value: string | null) => value ? new Date(value).toLocaleString() : "—";
function duration(milliseconds: number) {
  const minutes = Math.max(0, Math.floor(milliseconds / 60000));
  const days = Math.floor(minutes / 1440), hours = Math.floor(minutes % 1440 / 60), mins = minutes % 60;
  return [days ? `${days}d` : "", hours || days ? `${hours}h` : "", `${mins}m`].filter(Boolean).join(" ");
}

function Elapsed({work}:{work:ProductionOrder}) {
  const [now,setNow]=useState(Date.now());
  useEffect(()=>{ if(!work.started_at||work.finished_at)return;const timer=window.setInterval(()=>setNow(Date.now()),30000);return()=>window.clearInterval(timer);},[work.finished_at,work.started_at]);
  if(!work.started_at)return <div className="work-elapsed is-waiting"><span>Elapsed time</span><strong>Awaiting employee start</strong><small>Clock begins when Start work order is selected.</small></div>;
  const start=Date.parse(work.started_at),end=work.finished_at?Date.parse(work.finished_at):now,due=work.scheduled_finish_at?Date.parse(work.scheduled_finish_at):null;
  const progress=due&&due>start?Math.min(100,Math.max(0,(end-start)/(due-start)*100)):0;
  const late=Boolean(due&&end>due),active=!work.finished_at;
  return <div className={`work-elapsed${late?" is-late":""}`}><span>{active?"Open elapsed time":"Recorded cycle time"}</span><strong>{duration(end-start)}</strong><small>{due?`${late?active?"Past target":"Finished late":"Target"} · ${dateTime(work.scheduled_finish_at)}`:"No target recorded"}</small>{due&&<progress aria-label={`Elapsed time against target for WO-${work.work_number}`} value={progress} max={100}/>}</div>;
}

export function ProductionOrderCard({work,itemName,locationName,notes,employeeNames,busy,onStart,onComplete,onAddNote}:{
  work:ProductionOrder;itemName:string;locationName:string;notes:ProductionNote[];employeeNames:Map<string,string>;busy:boolean;
  onStart:()=>Promise<boolean>;onComplete:(good:number,scrap:number,reworked:number,reasonCode:string,reason:string)=>Promise<boolean>;onAddNote:(note:string)=>Promise<boolean>;
}) {
  const[note,setNote]=useState("");
  const total=Number(work.rolled_up_cost),good=Number(work.quantity_good),started=Number(work.quantity_started);
  const unitCost=good>0?total/good:started>0?total/started:0;
  const orderedNotes=useMemo(()=>[...notes].sort((a,b)=>Date.parse(b.created_at)-Date.parse(a.created_at)),[notes]);
  async function saveNote(){if(await onAddNote(note.trim()))setNote("");}
  return <article className="panel production-order-card" aria-label={`Work order WO-${work.work_number}`}>
    <header><div><div className="work-order-title"><strong>WO-{work.work_number}</strong><span className={`report-pill ${work.status}`}>{words(work.status)}</span>{work.is_demo_history&&<span className="demo-history-pill">Fictional history</span>}</div><h3>{itemName}</h3><p>{locationName} · {started} units issued</p></div><Elapsed work={work}/></header>
    <div className="work-order-metrics"><div><span>Total rolled-up component cost</span><strong>{money(total)}</strong></div><div><span>{good>0?"Rolled-up cost per good bike":"Estimated cost per started bike"}</span><strong>{money(unitCost)}</strong></div><div><span>Target finish</span><strong>{dateTime(work.scheduled_finish_at)}</strong></div></div>
    {work.finished_at&&<p className="production-outcome"><strong>{good} good</strong> · {Number(work.quantity_scrapped)} scrapped · {Number(work.quantity_reworked)} reworked{work.quality_reason_code?` · ${words(work.quality_reason_code)}`:""}{work.quality_reason?` — ${work.quality_reason}`:""}</p>}
    {work.status==="released"&&<button className="primary" disabled={busy||work.is_demo_history} onClick={()=>void onStart()}>Start WO-{work.work_number}</button>}
    {work.status==="in_progress"&&<ProductionCompletion workNumber={String(work.work_number)} started={started} busy={busy} onComplete={onComplete}/>} 
    <details className="work-order-notes"><summary><strong>Employee notes</strong><span>{orderedNotes.length}</span></summary><div className="work-note-list">{orderedNotes.length?orderedNotes.map(entry=><article key={entry.id}><p>{entry.note}</p><small>{entry.created_by?employeeNames.get(entry.created_by)??"Employee":"Demo history"} · {dateTime(entry.created_at)}</small></article>):<p className="muted">No notes yet. Notes are visible to all employee users.</p>}</div>{!work.is_demo_history&&<div className="work-note-entry"><label>Add a shared note<textarea value={note} maxLength={1000} onChange={event=>setNote(event.target.value)} placeholder="Handoff, inspection, parts, or schedule details"/></label><button className="secondary" disabled={busy||!note.trim()} onClick={()=>void saveNote()}>Add note</button></div>}</details>
  </article>;
}
