"use client";
import { useId, useState } from 'react';
import { simulationMetrics, type SimState } from '@/src/lib/supply-simulation';

export const simMoney = (v: number, compact = false) => new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD', maximumFractionDigits: compact ? 0 : 2, notation: compact && Math.abs(v) >= 100000 ? 'compact' : 'standard' }).format(v === 0 ? 0 : v);
export const simNumber = (v: number) => new Intl.NumberFormat('en-US', { maximumFractionDigits: 1 }).format(v === 0 ? 0 : v);
export const simPercent = (v: number | null) => v === null ? '—' : `${(v * 100).toFixed(1)}%`;

export function SupplyChart({ states, baseline, cursor, onSelect, mode }: { states: SimState[]; baseline: SimState[] | null; cursor: number; onSelect: (day: number) => void; mode: 'service' | 'finance' }) {
  const title = useId(), [hover, setHover] = useState<number | null>(null);
  const [table, setTable] = useState(false);
  const [series, setSeries] = useState(0);
  const labels = mode === 'service' ? ['Waiting', 'Delivered / day', 'In production'] : ['Revenue', 'Operating result', 'Cash'];
  const colors = ['#7daee8', '#8cc6ad', '#d6b879'];
  const values = states.map(s => { const m = simulationMetrics(s); return mode === 'service' ? [m.backlog, s.daily.delivered, m.inProduction] : [s.totals.revenue, m.profit, s.cash]; });
  const comparison = baseline?.slice(0, states.length).map(s => { const m = simulationMetrics(s); return mode === 'service' ? [m.backlog, s.daily.delivered, m.inProduction] : [s.totals.revenue, m.profit, s.cash]; });
  const selected = hover ?? cursor, rows = [...values.map(v => v[series]), ...(comparison?.map(v => v[series]) ?? []), 0];
  const max = Math.max(1, ...rows), min = Math.min(0, ...rows), width = 640, height = 160, pad = 28, lastDay = Math.max(7, states.length - 1);
  const x = (day: number) => pad + day / lastDay * (width - pad * 2), y = (value: number) => height - pad - (value - min) / (max - min) * (height - pad * 2);
  const line = (points: number[][]) => points.map((v, i) => `${i === 0 ? 'M' : 'L'}${x(i).toFixed(2)},${y(v[series]).toFixed(2)}`).join(' ');
  const format = (v: number) => mode === 'finance' ? simMoney(v, true) : simNumber(v);
  return <section className="sl-chart"><div className="sl-section-heading"><div><span className="sl-kicker">{mode === 'service' ? 'NETWORK PULSE' : 'FINANCIAL TRAJECTORY'}</span><h3>{mode === 'service' ? 'Service & flow' : 'The cost of every decision'}</h3></div><button className="sl-text-button" onClick={() => setTable(!table)}>{table ? 'Show chart' : 'View data'}</button></div>
    <div className="sl-chart-tabs">{labels.map((label, i) => <button key={label} aria-pressed={series === i} onClick={() => setSeries(i)}><i style={{ background: colors[i] }}/>{label}</button>)}</div>
    <div className="sl-chart-value"><strong style={{ color: colors[series] }}>{format(values[selected]?.[series] ?? 0)}</strong><span>Day {selected}{comparison && <> · comparison {format(comparison[selected]?.[series] ?? 0)}</>}</span></div>
    {table ? <div className="sl-table-wrap sl-chart-table"><table><caption className="sl-sr">{labels[series]} by simulation day</caption><thead><tr><th>Day</th><th>Active</th>{comparison && <th>Comparison</th>}</tr></thead><tbody>{states.map((s, i) => <tr key={s.day}><td><button className="sl-text-button" onClick={() => onSelect(s.day)}>Day {s.day}</button></td><td>{format(values[i][series])}</td>{comparison && <td>{format(comparison[i]?.[series] ?? 0)}</td>}</tr>)}</tbody></table></div> : <svg viewBox={`0 0 ${width} ${height}`} role="img" aria-labelledby={title} onMouseLeave={() => setHover(null)} onMouseMove={e => { const rect = e.currentTarget.getBoundingClientRect(); setHover(Math.max(0, Math.min(states.length - 1, Math.round(((e.clientX - rect.left) / rect.width * width - pad) / (width - pad * 2) * lastDay)))); }} onClick={() => onSelect(selected)}>
      <title id={title}>{`${labels[series]} over time. Use View data or the day slider for keyboard navigation.`}</title>
      {[min, min + (max - min) / 2, max].map((v, i) => <g key={i}><path d={`M${pad} ${y(v)}H${width - pad}`} className="sl-chart-grid"/><text x={pad} y={y(v) - 5} className="sl-axis">{mode === 'finance' ? new Intl.NumberFormat('en-US', { notation: 'compact', maximumFractionDigits: 0 }).format(v) : simNumber(v)}</text></g>)}
      {comparison && <path d={line(comparison)} fill="none" stroke="#8c97ac" strokeWidth="2" strokeDasharray="5 5"/>}
      <path d={line(values)} fill="none" stroke={colors[series]} strokeWidth="2.5" strokeLinejoin="round"/>
      <path d={`M${x(selected)} ${pad / 2}V${height - pad}`} stroke="#53667f" strokeDasharray="3 4"/>
      <circle cx={x(selected)} cy={y(values[selected]?.[series] ?? 0)} r="4" fill={colors[series]} stroke="#111c2c" strokeWidth="2"/>
      <text x={pad} y={height - 6} className="sl-axis">DAY 0</text><text x={width - pad} y={height - 6} textAnchor="end" className="sl-axis">DAY {lastDay}</text>
    </svg>}
    {comparison && <p className="sl-chart-note">Solid = active run · dashed = saved comparison · same seed</p>}
  </section>;
}
