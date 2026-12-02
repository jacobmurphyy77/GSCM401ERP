"use client";

import { useEffect, useMemo, useState } from "react";
import type { ReactNode } from "react";
import type { createClient } from "@/src/lib/supabase/client";
import { buildReports, reportNumber, reportsCsv, ReportFilters } from "@/src/lib/reporting";

type Client = ReturnType<typeof createClient>;
type Report = ReturnType<typeof buildReports>;
type Kind = "money" | "number" | "decimal" | "percent" | "text" | "days";
type Cell = string | number | null;
// Each column reads one stored value; the same values drive the table and the CSV.
type Column<T> = { label: string; value: (row: T) => Cell; kind?: Kind };
type Spec<T> = { title: string; formula: ReactNode; columns: Column<T>[]; rows: T[]; empty: string; total?: Cell[]; onRow?: (row: T) => void; rowHint?: string };
export type DetailKey = "revenue" | "cogs" | "grossProfit" | "operating" | "orders" | "units" | "averageOrder" | "valuation" | "available" | "low" | "turnover" | "production" | "suppliers" | "owed" | "overdue" | "received" | "margin" | "gmroi" | "sellThrough" | "returnRate" | "onTime" | "dpo" | `supplier:${string}` | `cost:${string}:${string}`;

const moneyFormat = new Intl.NumberFormat("en-US", { style: "currency", currency: "USD" });
const money = (value: number) => moneyFormat.format(value);
const num = (value: number, digits = 0) => new Intl.NumberFormat("en-US", { maximumFractionDigits: digits }).format(value);
function show(value: Cell, kind: Kind = "text") {
  if (value === null || value === "") return "—";
  if (typeof value === "string") return value;
  if (kind === "money") return money(value);
  if (kind === "percent") return `${num(value * 100, 1)}%`;
  if (kind === "decimal") return num(value, 2);
  if (kind === "days") return `${num(value, 1)} d`;
  return num(value);
}
const sum = <T,>(rows: T[], pick: (row: T) => number) => Math.round(rows.reduce((total, row) => total + pick(row), 0) * 100) / 100;
const F = ({ children }: { children: ReactNode }) => <code className="report-formula-math">{children}</code>;

export function DetailDialog({ detail, report, filters, supabase, onClose, onOpen }: { detail: DetailKey; report: Report; filters: ReportFilters; supabase: Client; onClose: () => void; onOpen: (key: DetailKey) => void }) {
  const [search, setSearch] = useState("");
  useEffect(() => {
    const close = (event: KeyboardEvent) => { if (event.key === "Escape") onClose(); };
    window.addEventListener("keydown", close);
    return () => window.removeEventListener("keydown", close);
  }, [onClose]);
  const period = `${filters.from} to ${filters.to} (${report.periodDays} days)`;
  const spec = useMemo(() => buildSpec(detail, report, period, onOpen), [detail, report, period, onOpen]);
  const cost = detail.startsWith("cost:") ? detail.split(":") : null;
  const needle = search.trim().toLowerCase();
  const rows = needle ? spec.rows.filter((row) => spec.columns.some((column) => String(column.value(row) ?? "").toLowerCase().includes(needle))) : spec.rows;
  function exportCsv() {
    const url = URL.createObjectURL(new Blob([reportsCsv(spec.columns.map((column) => column.label), rows.map((row) => spec.columns.map((column) => column.value(row))))], { type: "text/csv;charset=utf-8;" }));
    const link = document.createElement("a"); link.href = url; link.download = `wasatch-${detail.replaceAll(":", "-").slice(0, 40)}-${filters.from}-${filters.to}.csv`; link.click(); URL.revokeObjectURL(url);
  }
  return <div className="report-dialog-backdrop" onClick={onClose}>
    <section className="report-dialog" role="dialog" aria-modal="true" aria-label={spec.title} onClick={(event) => event.stopPropagation()}>
      <header><div><p className="report-eyebrow">BEHIND THE NUMBER</p><h3>{spec.title}</h3></div><button type="button" onClick={onClose} aria-label="Close details">✕</button></header>
      <div className="report-formula">{spec.formula}</div>
      {cost ? <CostHistory key={detail} supabase={supabase} itemId={cost[1]} locationId={cost[2]} report={report}/> : <>
        <div className="report-dialog-tools"><input type="search" placeholder="Search these records…" value={search} onChange={(event) => setSearch(event.target.value)} aria-label="Search records"/><span>{num(rows.length)} of {num(spec.rows.length)} records{spec.rowHint ? ` · ${spec.rowHint}` : ""}</span><button type="button" onClick={exportCsv} disabled={!rows.length}>Export CSV</button></div>
        {rows.length ? <div className="report-table-wrap report-dialog-table"><table><thead><tr>{spec.columns.map((column) => <th key={column.label}>{column.label}</th>)}</tr></thead>
          <tbody>{rows.map((row, index) => <tr key={index} className={spec.onRow ? "report-clickable-row" : undefined} onClick={spec.onRow ? () => spec.onRow!(row) : undefined}>{spec.columns.map((column) => <td key={column.label}>{show(column.value(row), column.kind)}</td>)}</tr>)}</tbody>
          {spec.total && !needle && <tfoot><tr>{spec.total.map((value, index) => <td key={index}>{show(value, spec.columns[index]?.kind)}</td>)}</tr></tfoot>}</table></div> : <p className="report-empty">{spec.empty}</p>}
      </>}
    </section>
  </div>;
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
function buildSpec(detail: DetailKey, report: Report, period: string, onOpen: (key: DetailKey) => void): Spec<any> {
  const ledgerColumns: Column<Report["ledger"][number]>[] = [
    { label: "Date", value: (row) => row.date }, { label: "Account", value: (row) => row.account }, { label: "Reference", value: (row) => row.reference },
    { label: "Posting type", value: (row) => row.referenceType.replaceAll("_", " ") }, { label: "Location", value: (row) => row.location },
    { label: "Debit", value: (row) => row.debit, kind: "money" }, { label: "Credit", value: (row) => row.credit, kind: "money" }, { label: "Amount in report", value: (row) => row.amount, kind: "money" }];
  const ledger = (account: (name: string) => boolean) => report.ledger.filter((row) => account(row.account));
  const ledgerTotal = (rows: Report["ledger"]) => ["Total", null, null, null, null, sum(rows, (row) => row.debit), sum(rows, (row) => row.credit), sum(rows, (row) => row.amount)];
  const stockColumns: Column<Report["stock"][number]>[] = [
    { label: "Product", value: (row) => row.item_name }, { label: "SKU", value: (row) => row.sku }, { label: "Location", value: (row) => row.location_name },
    { label: "On hand", value: (row) => reportNumber(row.on_hand), kind: "number" }, { label: "Weighted avg cost", value: (row) => reportNumber(row.average_cost), kind: "money" },
    { label: "Value (on hand × avg cost)", value: (row) => row.inventoryValue, kind: "money" }];
  const orderColumns: Column<Report["bookedOrders"][number]>[] = [
    { label: "Order", value: (row) => `#${row.orderNumber}` }, { label: "Revenue date", value: (row) => row.date }, { label: "Location", value: (row) => row.location },
    { label: "Units", value: (row) => row.units, kind: "number" }, { label: "Net revenue", value: (row) => row.revenue, kind: "money" }];
  const purchaseColumns: Column<Report["supplierScores"][number]["purchases"][number] & { supplier?: string }>[] = [
    { label: "PO", value: (row) => `#${row.poNumber}` }, { label: "Supplier", value: (row) => row.supplier ?? null }, { label: "Location", value: (row) => row.location }, { label: "Status", value: (row) => row.status.replaceAll("_", " ") },
    { label: "Ordered", value: (row) => row.orderedAt }, { label: "Expected", value: (row) => row.expectedAt }, { label: "Received", value: (row) => row.receivedAt },
    { label: "Quoted lead", value: (row) => row.quotedLeadDays, kind: "days" }, { label: "Actual lead", value: (row) => row.actualLeadDays, kind: "days" },
    { label: "Days late", value: (row) => row.daysLate, kind: "number" }, { label: "Units ordered", value: (row) => row.ordered, kind: "number" }, { label: "Units received", value: (row) => row.received, kind: "number" },
    { label: "Amount", value: (row) => row.amount, kind: "money" }, { label: "Owed", value: (row) => row.owed, kind: "money" }, { label: "Due", value: (row) => row.dueAt }];
  const allPurchases = report.supplierScores.flatMap((supplier) => supplier.purchases.map((row) => ({ ...row, supplier: supplier.name })));
  const stockRow = (row: Report["stock"][number]) => onOpen(`cost:${row.item_id}:${row.location_id}`);
  const workColumns: Column<Report["production"]["workOrders"][number]>[] = [
    { label: "Build", value: (row) => `#${reportNumber(row.work_number)}` }, { label: "Status", value: (row) => row.status.replaceAll("_", " ") },
    { label: "Started units", value: (row) => reportNumber(row.quantity_started), kind: "number" }, { label: "Good", value: (row) => reportNumber(row.quantity_good), kind: "number" },
    { label: "Scrapped", value: (row) => reportNumber(row.quantity_scrapped), kind: "number" },
    { label: "Reworked", value: (row) => reportNumber(row.quantity_reworked), kind: "number" },
    { label: "Cycle minutes", value: (row) => row.started_at && row.finished_at ? Math.round((Date.parse(row.finished_at) - Date.parse(row.started_at)) / 600) / 100 : null, kind: "decimal" },
    { label: "Target finish", value: (row) => row.scheduled_finish_at }, { label: "On time", value: (row) => row.finished_at&&row.scheduled_finish_at?Date.parse(row.finished_at)<=Date.parse(row.scheduled_finish_at)?"Yes":"No":null },
    { label: "Quality reason", value: (row) => row.quality_reason_code?.replaceAll("_"," ")??row.quality_reason }, { label: "Total rolled-up cost", value: (row) => reportNumber(row.rolled_up_cost), kind: "money" },
    { label: "Cost per good bike", value: (row) => reportNumber(row.quantity_good)>0?reportNumber(row.rolled_up_cost)/reportNumber(row.quantity_good):null, kind: "money" }];

  switch (detail) {
    case "revenue": { const rows = ledger((a) => a === "Revenue"); return { title: "Net revenue", formula: <><p><F>Net revenue = Σ Revenue credits (sales) − Σ Revenue debits (returns)</F></p><p>Every sale, online order and return posts a Revenue entry. These are all entries dated {period}. Sales tax is not revenue, so it is excluded.</p><p><strong>{money(sum(rows, (r) => r.credit))} − {money(sum(rows, (r) => r.debit))} = {money(report.revenue)}</strong>{report.companyScope ? "" : " (product/location filters allocate shared order entries by line value)"}</p></>, columns: ledgerColumns, rows, total: ledgerTotal(rows), empty: "No revenue was posted in this period." }; }
    case "cogs": { const rows = ledger((a) => a === "Cost of Goods Sold"); return { title: "Cost of goods sold", formula: <><p><F>COGS = Σ (units issued × saved weighted average cost) − cost of stock returned</F></p><p>Online payment books a provisional cost; physical fulfillment adjusts it to actual inventory cost. Counter sales use the cost at issue. Restocked returns reverse the saved issued cost. Entries dated {period}.</p><p><strong>{money(sum(rows, (r) => r.debit))} − {money(sum(rows, (r) => r.credit))} = {money(report.cogs)}</strong></p></>, columns: ledgerColumns, rows, total: ledgerTotal(rows), empty: "No cost of goods sold was posted in this period." }; }
    case "grossProfit": { const rows = report.trend.map((row) => ({ ...row, profit: Math.round((row.revenue - row.cogs) * 100) / 100 })); return { title: "Gross profit", formula: <><p><F>Gross profit = Net revenue − COGS</F> · <F>Gross margin = Gross profit ÷ Net revenue</F></p><p><strong>{money(report.revenue)} − {money(report.cogs)} = {money(report.grossProfit)}</strong> · margin {report.margin === null ? "—" : `${num(report.margin * 100, 1)}%`}</p><p className="report-dialog-links"><button type="button" onClick={() => onOpen("revenue")}>Revenue entries →</button><button type="button" onClick={() => onOpen("cogs")}>COGS entries →</button></p></>, columns: [{ label: "Period starting", value: (r: typeof rows[number]) => r.date }, { label: "Net revenue", value: (r) => r.revenue, kind: "money" }, { label: "COGS", value: (r) => r.cogs, kind: "money" }, { label: "Gross profit", value: (r) => r.profit, kind: "money" }, { label: "Margin", value: (r) => r.revenue ? r.profit / r.revenue : null, kind: "percent" }], rows, total: ["Total", report.revenue, report.cogs, report.grossProfit, report.margin], empty: "No postings in this period.", rowHint: "grouped by the chart's day/week setting" }; }
    case "operating": { const rows = ledger((a) => a !== "Revenue" && a !== "Cost of Goods Sold"); return { title: "Operating result", formula: <><p><F>Operating result = Gross profit − recorded operating expenses</F></p><p><strong>{money(report.grossProfit)} − {money(report.expenses)} = {money(report.operatingResult)}</strong></p><p>Expense accounts currently posted by the system: inventory adjustments and fully scrapped builds. Purchases are not expenses: bought stock becomes COGS only when it is sold.</p></>, columns: ledgerColumns, rows, total: ledgerTotal(rows), empty: "No operating expenses were recorded in this period, so operating result equals gross profit." }; }
    case "orders": return { title: "Booked orders", formula: <><p><F>Booked orders = count of distinct orders with sale revenue posted in the period</F></p><p><strong>{num(report.orderCount)} orders</strong> · {period}</p></>, columns: orderColumns, rows: report.bookedOrders, total: ["Total", null, null, sum(report.bookedOrders, (r) => r.units), sum(report.bookedOrders, (r) => r.revenue)], empty: "No orders were booked in this period." };
    case "averageOrder": return { title: "Average order value", formula: <><p><F>Average order = Net revenue ÷ Booked orders</F></p><p><strong>{money(report.revenue)} ÷ {num(report.orderCount)} = {report.orderCount ? money(report.revenue / report.orderCount) : "—"}</strong></p><p>Net revenue includes returns, so a return lowers the average without removing the order.</p></>, columns: orderColumns, rows: report.bookedOrders, empty: "No orders were booked in this period." };
    case "units": return { title: "Net units sold by product", formula: <><p><F>Net units = units on posted sales − units returned</F></p><p><strong>{num(report.products.reduce((t, r) => t + r.units, 0))} units</strong> · {period}</p></>, columns: [{ label: "Product", value: (r: Report["products"][number]) => r.name }, { label: "SKU", value: (r) => r.sku }, { label: "Net units", value: (r) => r.units, kind: "number" }, { label: "Net revenue", value: (r) => r.revenue, kind: "money" }], rows: report.products, empty: "No units were sold in this period." };
    case "valuation": { const rows = report.stock.filter((r) => reportNumber(r.on_hand) !== 0); return { title: "Inventory valuation (weighted average cost)", formula: <><p><F>Value of each bin = units on hand × weighted average cost</F> · <F>Inventory valuation = Σ all bins</F></p><p>Each receipt re-averages the cost: <F>new avg = (on hand × old avg + units received × PO unit cost) ÷ (on hand + units received)</F>. Sales issue stock at the current average. Restocked returns use their saved sale cost and re-average the destination bin.</p><p><strong>{num(rows.length)} stocked bins = {money(report.inventoryValue)}</strong> · current snapshot (dates do not change it).</p></>, columns: stockColumns, rows, total: ["Total", null, null, sum(rows, (r) => reportNumber(r.on_hand)), null, report.inventoryValue], onRow: stockRow, rowHint: "click a row to see its cost movements", empty: "No stock on hand for these filters." }; }
    case "available": return { title: "Available units", formula: <><p><F>Available = On hand − Reserved for orders and pending checkout holds</F></p><p><strong>{num(report.onHand)} − {num(report.reserved)} = {num(report.available)}</strong></p></>, columns: [...stockColumns.slice(0, 4), { label: "Reserved", value: (r: Report["stock"][number]) => reportNumber(r.reserved), kind: "number" }, { label: "Available", value: (r) => reportNumber(r.available), kind: "number" }], rows: report.stock.filter((r) => reportNumber(r.on_hand) || reportNumber(r.reserved)), total: ["Total", null, null, report.onHand, report.reserved, report.available], empty: "No stock for these filters." };
    case "low": return { title: "Below reorder point", formula: <><p><F>Lead-time demand = daily demand × supplier lead time</F> · <F>Reorder point = max(stored reorder point, lead-time demand)</F></p><p><F>Suggested order = Reorder point − Available − Already on order</F> · <F>Order by = today + days of supply − lead time</F></p><p>Daily demand = units sold in {period} (bikes include their parts through the bill of materials) ÷ {report.periodDays}.</p></>, columns: [{ label: "Product", value: (r: Report["stock"][number]) => r.item_name }, { label: "Location", value: (r) => r.location_name }, { label: "Available", value: (r) => reportNumber(r.available), kind: "number" }, { label: "Annual demand", value: (r) => r.annualDemand, kind: "number" }, { label: "Lead time", value: (r) => r.leadTimeDays, kind: "days" }, { label: "Lead-time demand", value: (r) => r.leadDemand, kind: "number" }, { label: "Reorder point", value: (r) => r.reorderPoint, kind: "number" }, { label: "On order", value: (r) => r.onOrder, kind: "number" }, { label: "Suggested", value: (r) => r.suggested, kind: "number" }, { label: "EOQ", value: (r) => r.eoq, kind: "number" }, { label: "Order by", value: (r) => r.orderBy }], rows: report.lowStock, empty: "Nothing is below its reorder point." };
    case "turnover": return { title: "Inventory turnover", formula: <><p><F>Turnover = COGS for the period ÷ current inventory valuation</F></p><p><strong>{money(report.cogs)} ÷ {money(report.inventoryValue)} = {report.turnover === null ? "—" : `${num(report.turnover, 2)}×`}</strong> for {period}</p><p>Annualized: <F>{report.turnover === null ? "—" : num(report.turnover, 2)} × 365 ÷ {report.periodDays} = {report.annualizedTurnover === null ? "—" : `${num(report.annualizedTurnover, 2)}×`} per year</F> · Days of inventory on hand: <F>{report.turnover ? num(report.periodDays / report.turnover, 0) : "—"} days</F></p><p className="report-dialog-links"><button type="button" onClick={() => onOpen("cogs")}>COGS entries →</button><button type="button" onClick={() => onOpen("valuation")}>Valuation by bin →</button></p></>, columns: [{ label: "Product", value: (r: Report["itemTurnover"][number]) => r.name }, { label: "SKU", value: (r) => r.sku }, { label: "Period COGS", value: (r) => r.cogs, kind: "money" }, { label: "Current value", value: (r) => r.value, kind: "money" }, { label: "Turnover", value: (r) => r.turnover, kind: "decimal" }], rows: report.itemTurnover, total: ["Total", null, report.cogs, report.inventoryValue, report.turnover], rowHint: "by product: which items move and which sit", empty: "No cost or stock for these filters." };
    case "production": return { title: "Production builds", formula: <><p><F>First-pass yield = good ÷ (good + scrapped + reworked)</F> · <F>On time = finish ≤ target</F> · <F>Cycle = finish − employee start</F></p><p><strong>{num(report.production.good)} good · {num(report.production.scrap)} scrapped · {num(report.production.reworked)} reworked · {report.production.completed} completed · {report.production.incomplete} incomplete</strong></p></>, columns: workColumns, rows: report.production.workOrders, empty: "No production orders in this period." };
    case "suppliers": return { title: "Supplier purchase orders", formula: <><p><F>Actual lead time = received date − ordered date</F> · <F>On time = received on or before expected date</F> · <F>Fill rate = units received ÷ units ordered on received or past-due POs</F></p><p><F>Score = 60% × on-time rate + 40% × fill rate</F> · Keep ≥ 90 · Watch ≥ 70 · Review &lt; 70</p></>, columns: purchaseColumns, rows: allPurchases, empty: "No purchase orders were placed in this period." };
    case "owed": case "overdue": { const rows = allPurchases.filter((r) => r.owed > 0 && (detail === "owed" || (r.dueAt !== null && r.dueAt < new Date().toISOString().slice(0, 10)))); return { title: detail === "owed" ? "Outstanding supplier balances" : "Overdue supplier balances", formula: <p><F>Owed = PO amount − recorded payments</F>{detail === "overdue" ? <> · <F>Overdue = owed and past the stored invoice due date</F></> : null}</p>, columns: purchaseColumns, rows, total: ["Total", null, null, null, null, null, null, null, null, null, null, null, sum(rows, (r) => r.amount), sum(rows, (r) => r.owed), null], empty: "Nothing is owed for these filters." }; }
    case "received": return { title: "Received purchase orders", formula: <p><F>Actual lead time = received date − ordered date</F> · compared with the supplier&apos;s quoted lead time</p>, columns: purchaseColumns, rows: allPurchases.filter((r) => r.receivedAt), empty: "No purchase orders were received in this period." };
    case "margin": case "gmroi": case "sellThrough": {
      const r = report.ratios;
      const pct = (value: number | null) => value === null ? "—" : `${num(value * 100, 1)}%`;
      const productColumns: Column<Report["productProfit"][number]>[] = detail === "sellThrough"
        ? [{ label: "Product", value: (row) => row.name }, { label: "SKU", value: (row) => row.sku }, { label: "Units sold", value: (row) => row.units, kind: "number" }, { label: "Units on hand", value: (row) => row.onHand, kind: "number" }, { label: "Sell-through", value: (row) => row.sellThrough, kind: "percent" }]
        : [{ label: "Product", value: (row) => row.name }, { label: "SKU", value: (row) => row.sku }, { label: "Net revenue", value: (row) => row.revenue, kind: "money" }, { label: "COGS", value: (row) => row.cogs, kind: "money" }, { label: "Gross profit", value: (row) => row.grossProfit, kind: "money" }, { label: "Margin", value: (row) => row.margin, kind: "percent" }, { label: "Inventory value", value: (row) => row.value, kind: "money" }, { label: "GMROI (yearly)", value: (row) => row.gmroi, kind: "decimal" }];
      const formula = detail === "margin"
        ? <><p><F>Gross margin = Gross profit ÷ Net revenue</F></p><p><strong>{money(report.grossProfit)} ÷ {money(report.revenue)} = {pct(r.grossMargin)}</strong></p><p>Why it matters: it shows pricing power and product cost control. Products below the company margin pull it down.</p></>
        : detail === "gmroi"
        ? <><p><F>GMROI = yearly gross profit ÷ inventory at cost</F> = <F>(gross profit × 365 ÷ {report.periodDays}) ÷ inventory value</F></p><p><strong>({money(report.grossProfit)} × 365 ÷ {report.periodDays}) ÷ {money(report.inventoryValue)} = {r.gmroi === null ? "—" : money(r.gmroi)}</strong> of gross profit per $1 of stock per year</p><p>Why it matters: it tells a retailer which products earn their keep. Above $1 means the stock pays for itself within a year. Uses current inventory at cost as the investment.</p></>
        : <><p><F>Sell-through = units sold ÷ (units sold + units still on hand)</F></p><p><strong>{num(r.unitsSold)} ÷ ({num(r.unitsSold)} + {num(r.onHandTotal)}) = {pct(r.sellThrough)}</strong> for {period}</p><p>Why it matters: low sell-through flags stock that is sitting; high sell-through flags possible stockouts.</p></>;
      return { title: detail === "margin" ? "Gross margin by product" : detail === "gmroi" ? "GMROI: gross margin return on inventory" : "Sell-through by product", formula, columns: productColumns, rows: detail === "sellThrough" ? [...report.productProfit].sort((a, b) => (b.sellThrough ?? 0) - (a.sellThrough ?? 0)) : report.productProfit, empty: "No product sales in this period." };
    }
    case "returnRate": { const rows = report.ledger.filter((row) => row.account === "Revenue" && row.amount < 0); return { title: "Return rate", formula: <><p><F>Return rate = returned sales ÷ gross sales</F></p><p><strong>{money(report.returnsAmount)} ÷ {money(report.grossSales)} = {report.ratios.returnRate === null ? "—" : `${num(report.ratios.returnRate * 100, 2)}%`}</strong> for {period}</p><p>Why it matters: rising returns point to quality, fit or expectation problems before they show up in profit.</p></>, columns: ledgerColumns, rows, total: ledgerTotal(rows), empty: "No returns were posted in this period." }; }
    case "onTime": { const rows = allPurchases.filter((row) => row.receivedAt); return { title: "Supplier on-time delivery", formula: <><p><F>On-time rate = POs received on or before the expected date ÷ POs received</F></p><p><strong>{num(report.ratios.onTimePurchases)} ÷ {num(report.ratios.receivedPurchases)} = {report.ratios.supplierOnTime === null ? "—" : `${num(report.ratios.supplierOnTime * 100, 1)}%`}</strong> · expected date = order date + quoted lead time</p><p>Why it matters: late suppliers force higher safety stock and earlier order-by dates.</p></>, columns: purchaseColumns, rows, empty: "No purchase orders were received in this period." }; }
    case "dpo": { const rows = allPurchases.filter((row) => row.owed > 0); return { title: "Days payable outstanding", formula: <><p><F>Days payable = amount still owed to suppliers ÷ (purchases in the period ÷ days)</F></p><p><strong>{money(report.ratios.owedTotal)} ÷ ({money(report.ratios.purchasedTotal)} ÷ {report.periodDays}) = {report.ratios.daysPayable === null ? "—" : `${num(report.ratios.daysPayable, 1)} days`}</strong></p><p>Why it matters: how long the company keeps supplier cash before paying; compare it with the suppliers&apos; payment terms.</p></>, columns: purchaseColumns, rows, total: ["Total", null, null, null, null, null, null, null, null, null, null, null, sum(rows, (row) => row.amount), sum(rows, (row) => row.owed), null], empty: "Nothing is owed to suppliers for these filters." }; }
    default: {
      if (detail.startsWith("supplier:")) {
        const supplier = report.supplierScores.find((row) => row.id === detail.slice(9));
        const received = supplier?.purchases.filter((r) => r.actualLeadDays !== null) ?? [];
        return { title: supplier ? `${supplier.name} · purchase orders` : "Supplier", formula: supplier ? <><p><F>Average actual lead = Σ (received − ordered) ÷ received POs</F> = {received.length ? `${received.map((r) => r.actualLeadDays).join(" + ")} ÷ ${received.length} = ${num(supplier.actualLeadDays ?? 0, 1)} days` : "no receipts yet"} · quoted {num(reportNumber(supplier.quoted_lead_days))} days</p><p>On time {supplier.onTimeRate === null ? "—" : `${num(supplier.onTimeRate * 100, 0)}%`} · fill rate {supplier.fillRate === null ? "—" : `${num(supplier.fillRate * 100, 0)}%`} → score {supplier.score ?? "—"} ({supplier.rating})</p></> : null, columns: purchaseColumns, rows: supplier?.purchases ?? [], empty: "This supplier has no purchase orders in this period." };
      }
      const [, itemId, locationId] = detail.split(":");
      const row = report.stock.find((r) => r.item_id === itemId && r.location_id === locationId);
      return { title: row ? `${row.item_name} · ${row.location_name} · cost history` : "Cost history", formula: row ? <><p><F>{num(reportNumber(row.on_hand))} on hand × {money(reportNumber(row.average_cost))} weighted average cost = {money(row.inventoryValue)}</F></p><p>Each receipt re-averages: <F>(on hand × old avg + units received × PO unit cost) ÷ (on hand + units received)</F>. Sales, transfers out and adjustments move units at the current average.</p><p className="report-dialog-links"><button type="button" onClick={() => onOpen("valuation")}>← Back to all bins</button></p></> : null, columns: [], rows: [], empty: "" };
    }
  }
}

type Movement = { created_at: string; reason_code: string; reference_type: string; quantity_delta: number; unit_cost: number };
function CostHistory({ supabase, itemId, locationId, report }: { supabase: Client; itemId: string; locationId: string; report: Report }) {
  const [rows, setRows] = useState<Movement[] | null>(null);
  const [error, setError] = useState("");
  const current = report.stock.find((r) => r.item_id === itemId && r.location_id === locationId);
  useEffect(() => {
    let live = true;
    void supabase.from("inventory_movements").select("created_at,reason_code,reference_type,quantity_delta,unit_cost").eq("item_id", itemId).eq("location_id", locationId).order("created_at", { ascending: false }).limit(200)
      .then(({ data, error: failure }) => { if (!live) return; if (failure) setError(failure.message); else setRows((data ?? []) as Movement[]); });
    return () => { live = false; };
  }, [supabase, itemId, locationId]);
  if (error) return <p className="report-empty">Movement history could not be loaded ({error}).</p>;
  if (!rows) return <p className="report-empty" role="status">Loading stock movements…</p>;
  if (!rows.length) return <p className="report-empty">No recorded movements for this bin yet. Its stock comes from the opening balance{current ? ` at ${money(reportNumber(current.average_cost))} per unit` : ""}, and its value is on hand × that cost. Movement history needs database migration 009 (read access to inventory movements).</p>;
  // Walk back from today's balance so every movement shows the on-hand quantity it left behind.
  let balance = reportNumber(current?.on_hand);
  const withBalance = rows.map((row) => { const after = balance; balance -= reportNumber(row.quantity_delta); return { ...row, after }; });
  return <div className="report-table-wrap report-dialog-table"><table><thead><tr><th>Date</th><th>Movement</th><th>Source</th><th>Units</th><th>Unit cost</th><th>Value change</th><th>On hand after</th></tr></thead>
    <tbody>{withBalance.map((row, index) => <tr key={index}><td>{new Date(row.created_at).toLocaleString()}</td><td>{row.reason_code.replaceAll("_", " ").toLowerCase()}</td><td>{row.reference_type.replaceAll("_", " ")}</td><td>{reportNumber(row.quantity_delta) > 0 ? "+" : ""}{num(reportNumber(row.quantity_delta))}</td><td>{money(reportNumber(row.unit_cost))}</td><td>{money(reportNumber(row.quantity_delta) * reportNumber(row.unit_cost))}</td><td>{num(row.after)}</td></tr>)}</tbody></table>
    {rows.length === 200 && <p className="report-footnote">Showing the latest 200 movements.</p>}</div>;
}
