"use client";
import { backlog, simulationMetrics, type SimConfig, type SimState } from '@/src/lib/supply-simulation';
import { simNumber } from './supply-lab-charts';
export type SimStage = 'suppliers' | 'materials' | 'production' | 'distribution' | 'customers';
export function LabGlyph({ name, size = 22 }: { name: string; size?: number }) {
  const paths: Record<string, React.ReactNode> = {
    suppliers: <><path d="M3 21V7l6 4V7l6 4V3h6v18H3Z"/><path d="M7 16h1m4 0h1m4 0h1"/></>,
    materials: <><path d="m3 7 9-4 9 4-9 5-9-5Zm0 0v10l9 5 9-5V7M12 12v10M8 5l9 5"/></>,
    production: <><path d="M4 4h16v16H4zM9 4v5h6V4M8 15h8M8 18h5"/><path d="m2 11 3 3m17-3-3 3"/></>,
    distribution: <><path d="M2 6h13v12H2zM15 10h4l3 4v4h-7"/><circle cx="6" cy="19" r="2"/><circle cx="18" cy="19" r="2"/></>,
    customers: <><path d="m3 10 3-6h12l3 6M4 10v11h16V10M2 10h20M9 21v-7h6v7"/></>,
    play: <path d="m8 4 12 8-12 8V4Z"/>, pause: <><path d="M8 4v16M16 4v16"/></>, reset: <><path d="M4 9a8 8 0 1 1 0 7M4 3v6h6"/></>, arrow: <path d="M4 12h16m-6-6 6 6-6 6"/>,
  };
  return <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">{paths[name] ?? paths.materials}</svg>;
}
export function SupplyNetwork({ config: c, state: s, stage, onStage, playing }: { config: SimConfig; state: SimState; stage: SimStage; onStage: (stage: SimStage) => void; playing: boolean }) {
  const m = simulationMetrics(s), suppliers = new Set(c.parts.map(p => p.supplier)).size;
  const nodes: { id: SimStage; label: string; value: string; detail: string; x: number; y: number }[] = [
    { id: 'suppliers', label: 'Suppliers', value: String(suppliers), detail: `${m.incoming} parts inbound`, x: 2, y: 28 },
    { id: 'materials', label: 'Materials hub', value: simNumber(m.materialUnits), detail: `${c.parts.length} component SKUs`, x: 23, y: 28 },
    { id: 'production', label: 'Assembly & quality', value: String(m.inProduction), detail: `${s.daily.good} passed today`, x: 44, y: 28 },
    { id: 'distribution', label: 'Distribution', value: String(m.inTransit), detail: `${s.daily.delivered} delivered today`, x: 65, y: 28 },
  ];
  const disruptions = c.disruptions.filter(e => s.day >= e.start && s.day < e.start + e.duration);
  return <section className={`sl-network ${playing ? 'sl-running' : ''}`} aria-label="Interactive supply-chain network">
    <div className="sl-section-heading"><div><span className="sl-kicker">A CONNECTED UTAH NETWORK</span><h3>Follow the flow.</h3></div><span className="sl-network-status"><i/>{playing ? 'Simulation running' : s.day === 0 ? 'Ready to simulate' : 'Simulation paused'}</span></div>
    <div className="sl-network-canvas">
      <svg viewBox="0 0 1000 330" preserveAspectRatio="none" className="sl-routes" aria-hidden="true">
        <defs><pattern id="sl-grid" width="25" height="25" patternUnits="userSpaceOnUse"><circle cx="1" cy="1" r=".7" fill="#3b506b"/></pattern><linearGradient id="sl-route"><stop stopColor="#608bb7"/><stop offset="1" stopColor="#a0cfbd"/></linearGradient></defs>
        <rect width="1000" height="330" fill="url(#sl-grid)" opacity=".4"/>
        <path d="m10 315 140-140 70 80 105-150 130 140 80-80 100 90 95-145 170 210" fill="none" stroke="#2d4159" strokeWidth="1" opacity=".45"/>
        <path d="M110 158H775M775 158Q830 158 850 68H910M775 158H910M775 158Q830 158 850 258H910" className="sl-route-back"/>
        <path d="M110 158H775M775 158Q830 158 850 68H910M775 158H910M775 158Q830 158 850 258H910" className="sl-route-flow"/>
      </svg>
      {nodes.map(node => <button key={node.id} className={`sl-network-node ${stage === node.id ? 'sl-node-selected' : ''}`} style={{ left: `${node.x}%`, top: `${node.y}%` }} onClick={() => onStage(node.id)} aria-pressed={stage === node.id}>
        <span className="sl-node-icon"><LabGlyph name={node.id}/></span><span className="sl-node-name">{node.label}</span><strong>{node.value}</strong><small>{node.detail}</small>
      </button>)}
      <div className="sl-store-nodes">{c.cities.map(city => { const waiting = backlog(s, undefined, city.id), delivered = s.orders.filter(o => o.cityId === city.id).reduce((n, o) => n + o.delivered, 0); return <button key={city.id} className={`sl-city-node ${stage === 'customers' ? 'sl-node-selected' : ''}`} onClick={() => onStage('customers')}><LabGlyph name="customers" size={17}/><span>{city.name}<small>{delivered} delivered · {waiting} waiting</small></span><i className={waiting > 0 ? 'sl-amber' : ''}/></button>; })}</div>
      <div className="sl-flow-caption"><span>DEPENDENT DEMAND</span><span>COMPONENTS → BIKES → CUSTOMERS</span></div>
    </div>
    <div className="sl-network-bottom"><span>Click any stage to inspect its work.</span><span>{disruptions.length ? `${disruptions.length} active disruption${disruptions.length === 1 ? '' : 's'}` : 'All routes monitored'} <i className={disruptions.length ? 'sl-amber' : ''}/></span></div>
  </section>;
}
