"use client";

import { useEffect, useState } from "react";
import { createPortal } from "react-dom";
import type { DetailKey } from "@/src/components/report-details";
import { buildReports, reportPeriodDays, reportsCsv, validReportDates, ReportFilters } from "@/src/lib/reporting";

type Report = ReturnType<typeof buildReports>;
type Line = { label: string; current: number | null; prior: number | null; kind: "money" | "percent"; style?: "subtotal" | "total"; indent?: boolean; detail?: DetailKey };
const dayMs = 86_400_000;
const shift = (date: string, days: number) => new Date(Date.parse(`${date}T00:00:00Z`) + days * dayMs).toISOString().slice(0, 10);

// The comparison period has the same length and ends the day before the selected period starts.
export function previousPeriod(filters: ReportFilters): ReportFilters {
  if (!validReportDates(filters)) return { ...filters };
  const days = reportPeriodDays(filters);
  return { ...filters, from: shift(filters.from, -days), to: shift(filters.from, -1) };
}

export function statementLines(current: Report, prior: Report): Line[] {
  const operatingMargin = (r: Report) => r.revenue ? r.operatingResult / r.revenue : null;
  return [
    { label: "Gross sales", current: current.grossSales, prior: prior.grossSales, kind: "money", indent: true, detail: "revenue" },
    { label: "Less: returns", current: -current.returnsAmount, prior: -prior.returnsAmount, kind: "money", indent: true, detail: "returnRate" },
    { label: "Net revenue", current: current.revenue, prior: prior.revenue, kind: "money", style: "subtotal", detail: "revenue" },
    { label: "Cost of goods sold", current: -current.cogs, prior: -prior.cogs, kind: "money", indent: true, detail: "cogs" },
    { label: "Gross profit", current: current.grossProfit, prior: prior.grossProfit, kind: "money", style: "subtotal", detail: "grossProfit" },
    { label: "Gross margin", current: current.margin, prior: prior.margin, kind: "percent", indent: true, detail: "margin" },
    { label: "Operating expenses", current: -current.expenses, prior: -prior.expenses, kind: "money", indent: true, detail: "operating" },
    { label: "Operating result", current: current.operatingResult, prior: prior.operatingResult, kind: "money", style: "total", detail: "operating" },
    { label: "Operating margin", current: operatingMargin(current), prior: operatingMargin(prior), kind: "percent", indent: true, detail: "operating" },
  ];
}

const moneyFormat = new Intl.NumberFormat("en-US", { style: "currency", currency: "USD" });
const showMoney = (value: number) => Math.abs(value) < 0.005 ? moneyFormat.format(0) : value < 0 ? `(${moneyFormat.format(-value)})` : moneyFormat.format(value);
const showValue = (value: number | null, kind: Line["kind"]) => value === null ? "—" : kind === "money" ? showMoney(value) : `${(value * 100).toFixed(1)}%`;
function change(line: Line, priorComplete = true) {
  if (!priorComplete || line.current === null || line.prior === null) return "—";
  if (line.kind === "percent") { const points = (line.current - line.prior) * 100; return `${points >= 0 ? "+" : ""}${points.toFixed(1)} pts`; }
  if (!line.prior) return line.current ? "new" : "—";
  const pct = (line.current - line.prior) / Math.abs(line.prior) * 100;
  return `${pct >= 0 ? "+" : ""}${pct.toFixed(1)}%`;
}
const shareOfRevenue = (line: Line, revenue: number) => line.kind === "money" && line.current !== null && revenue ? `${(line.current / revenue * 100).toFixed(1)}%` : "";

// A comparison is only fair when the stored history covers the whole prior period.
export const priorIsComplete = (filters: ReportFilters, historyStart: string | null) => Boolean(validReportDates(filters) && historyStart && historyStart <= previousPeriod(filters).from);
type StatementProps = { report: Report; prior: Report; filters: ReportFilters; scope: string; historyStart: string | null; onOpen: (key: DetailKey) => void };

export function IncomeStatement({ report, prior, filters, scope, historyStart, onOpen }: StatementProps) {
  const [printing, setPrinting] = useState(false);
  const lines = statementLines(report, prior);
  const priorFilters = previousPeriod(filters);
  const complete = priorIsComplete(filters, historyStart);
  const priorCell = (line: Line) => complete ? showValue(line.prior, line.kind) : "—";
  useEffect(() => {
    if (!printing) return;
    document.body.classList.add("print-income-statement");
    const done = () => { document.body.classList.remove("print-income-statement"); setPrinting(false); };
    window.addEventListener("afterprint", done, { once: true });
    const timer = window.setTimeout(() => window.print(), 50);
    return () => { window.clearTimeout(timer); window.removeEventListener("afterprint", done); document.body.classList.remove("print-income-statement"); };
  }, [printing]);
  function downloadCsv() {
    const rows: (string | number | null)[][] = [["Wasatch Cycle Works — Income statement (Profit & Loss)"], [`Period ${filters.from} to ${filters.to}`, `Prior period ${priorFilters.from} to ${priorFilters.to}`, scope], [],
      ...lines.map((line) => [line.label, line.current === null ? null : line.kind === "percent" ? Math.round(line.current * 10000) / 100 : line.current, !complete || line.prior === null ? null : line.kind === "percent" ? Math.round(line.prior * 10000) / 100 : line.prior, change(line, complete), shareOfRevenue(line, report.revenue)])];
    const csv = reportsCsv(["Line (percent lines in %)", "This period", "Prior period", "Change", "% of net revenue"], rows);
    const url = URL.createObjectURL(new Blob([csv], { type: "text/csv;charset=utf-8;" }));
    const link = document.createElement("a"); link.href = url; link.download = `wasatch-income-statement-${filters.from}-${filters.to}.csv`; link.click(); URL.revokeObjectURL(url);
  }
  return <>
    <div className="report-statement-tools"><button type="button" onClick={() => setPrinting(true)}>Print / Save PDF</button><button type="button" onClick={downloadCsv}>Download CSV</button></div>
    <div className="report-table-wrap report-income-table"><table><thead><tr><th>Line</th><th>This period</th><th>Prior period</th><th>Change</th></tr></thead>
      <tbody>{lines.map((line) => <tr key={line.label} className={`report-clickable-row ${line.style ?? ""} ${line.indent ? "indent" : ""}`} onClick={() => line.detail && onOpen(line.detail)}><td>{line.label}</td><td>{showValue(line.current, line.kind)}</td><td>{priorCell(line)}</td><td>{change(line, complete)}</td></tr>)}</tbody></table></div>
    <p className="report-footnote">{complete ? <>Prior period: {priorFilters.from} to {priorFilters.to}, the same number of days immediately before.</> : <>No comparison: the prior period ({priorFilters.from} to {priorFilters.to}) starts before the stored history{historyStart ? ` (first record ${historyStart})` : ""}. Choose a shorter range, such as the last 30 or 60 days, to compare.</>} Deductions are shown in (parentheses). Click a line to see its records.</p>
    {printing && createPortal(<PrintableStatement lines={lines} report={report} filters={filters} priorFilters={priorFilters} scope={scope} complete={complete}/>, document.body)}
  </>;
}

function PrintableStatement({ lines, report, filters, priorFilters, scope, complete }: { lines: Line[]; report: Report; filters: ReportFilters; priorFilters: ReportFilters; scope: string; complete: boolean }) {
  return <section className="report-print-statement">
    <header><div><strong>WASATCH CYCLE WORKS</strong><span>Utah · Bicycle retail and assembly</span></div><div><h1>Income statement (Profit &amp; Loss)</h1><p>For the period {filters.from} to {filters.to} ({reportPeriodDays(filters)} days)</p><p>{complete ? `Compared with ${priorFilters.from} to ${priorFilters.to}` : "No prior-period comparison (not enough stored history)"} · {scope}</p></div></header>
    <table><thead><tr><th></th><th>This period</th><th>% of net revenue</th><th>Prior period</th><th>Change</th></tr></thead>
      <tbody>{lines.map((line) => <tr key={line.label} className={`${line.style ?? ""} ${line.indent ? "indent" : ""}`}><td>{line.label}</td><td>{showValue(line.current, line.kind)}</td><td>{shareOfRevenue(line, report.revenue)}</td><td>{complete ? showValue(line.prior, line.kind) : "—"}</td><td>{change(line, complete)}</td></tr>)}</tbody></table>
    <footer><p>Basis: computed from posted financial entries in the Wasatch ERP. Revenue excludes sales tax. Cost of goods sold uses saved issue costs; paid online orders remain provisional until fulfillment. Deductions are shown in (parentheses).</p><p>Generated {new Date().toLocaleString()} · {report.ledger.length} posted entries in this period.</p></footer>
  </section>;
}

type RatioKey = keyof Pick<Report["ratios"], "grossMargin" | "gmroi" | "annualTurnover" | "daysOfInventory" | "sellThrough" | "returnRate" | "supplierOnTime" | "daysPayable">;
const ratioCards: { key: RatioKey; name: string; kind: "percent" | "times" | "days" | "money"; meaning: string; detail: DetailKey; higherIsBetter: boolean }[] = [
  { key: "grossMargin", name: "Gross margin", kind: "percent", meaning: "Share of each sales dollar left after product cost", detail: "margin", higherIsBetter: true },
  { key: "gmroi", name: "GMROI", kind: "money", meaning: "Yearly gross profit earned per $1 held in inventory", detail: "gmroi", higherIsBetter: true },
  { key: "annualTurnover", name: "Inventory turnover", kind: "times", meaning: "How many times a year the stock sells through", detail: "turnover", higherIsBetter: true },
  { key: "daysOfInventory", name: "Days of inventory", kind: "days", meaning: "How long current stock lasts at the period's sales pace", detail: "turnover", higherIsBetter: false },
  { key: "sellThrough", name: "Sell-through", kind: "percent", meaning: "Units sold ÷ (units sold + units still on hand)", detail: "sellThrough", higherIsBetter: true },
  { key: "returnRate", name: "Return rate", kind: "percent", meaning: "Returned sales as a share of gross sales", detail: "returnRate", higherIsBetter: false },
  { key: "supplierOnTime", name: "Supplier on-time", kind: "percent", meaning: "Received purchase orders that arrived by the expected date", detail: "onTime", higherIsBetter: true },
  { key: "daysPayable", name: "Days payable", kind: "days", meaning: "Days of purchasing still owed to suppliers", detail: "dpo", higherIsBetter: false },
];
const showRatio = (value: number | null, kind: (typeof ratioCards)[number]["kind"]) => value === null || !Number.isFinite(value) ? "—" : kind === "percent" ? `${(value * 100).toFixed(1)}%` : kind === "times" ? `${value.toFixed(2)}×` : kind === "days" ? `${Math.round(value)} days` : moneyFormat.format(value);

export function KeyRatios({ report, prior, complete, onOpen }: { report: Report; prior: Report; complete: boolean; onOpen: (key: DetailKey) => void }) {
  return <div className="report-ratio-grid">{ratioCards.map((card) => {
    const value = report.ratios[card.key], before = prior.ratios[card.key];
    // Only call a change better or worse when it is visible at the precision shown.
    const trend = !complete || value === null || before === null || !Number.isFinite(value) || !Number.isFinite(before) || showRatio(value, card.kind) === showRatio(before, card.kind) ? null : (value > before) === card.higherIsBetter ? "better" : "worse";
    return <button type="button" key={card.key} className="report-ratio" onClick={() => onOpen(card.detail)} aria-label={`${card.name}: ${showRatio(value, card.kind)}. Show how it is calculated`}>
      <span className="report-ratio-name">{card.name}</span><strong>{showRatio(value, card.kind)}</strong><small>{card.meaning}</small>
      <span className={`report-ratio-prior ${trend ?? ""}`}>{complete ? <>Prior period {showRatio(before, card.kind)}{trend ? ` · ${trend}` : " · no change"}</> : "Prior period: not enough history"}</span>
    </button>;
  })}</div>;
}
