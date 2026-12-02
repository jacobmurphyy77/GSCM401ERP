"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { ReactNode } from "react";
import type { createClient } from "@/src/lib/supabase/client";
import { DetailDialog, type DetailKey } from "@/src/components/report-details";
import { IncomeStatement, KeyRatios, previousPeriod, priorIsComplete } from "@/src/components/report-statements";
import { buildReports, ReportBom, ReportData, ReportEntry, ReportFilters, ReportItem, ReportLocation, reportNumber, validReportDates, ReportOrder, ReportPayment, ReportPurchase, ReportReturn, reportsCsv, ReportStock, ReportSupplier, ReportWorkOrder } from "@/src/lib/reporting";

type Client = ReturnType<typeof createClient>;
type Section = "finance" | "sales" | "inventory" | "production" | "suppliers";
const money = (value: number) => new Intl.NumberFormat("en-US", { style: "currency", currency: "USD" }).format(value);
const number = (value: number, digits = 0) => new Intl.NumberFormat("en-US", { maximumFractionDigits: digits }).format(value);
const optionalNumber = (value: number | null) => value === null ? "—" : number(value);
const percent = (value: number | null) => value === null ? "—" : `${number(value * 100, 1)}%`;
const text = (value: unknown) => String(value ?? "—").replaceAll("_", " ");
const emptyData: ReportData = { items: [], locations: [], orders: [], returns: [], entries: [], stock: [], workOrders: [], suppliers: [], purchaseOrders: [], bom: [] };
const columns = { items: "*", locations: "id,name,city,location_type", orders: "id,order_number,location_id,status,payment_status,requested_at,subtotal,discount_amount,sales_order_lines(item_id,quantity,unit_price,unit_cost)", returns: "id,order_id,item_id,location_id,quantity,created_at", entries: "id,entry_date,account,debit,credit,reference_type,reference_id,location_id,item_id", stock: "item_id,item_name,sku,location_id,location_name,on_hand,reserved,available,average_cost", workOrders: "id,work_number,item_id,location_id,quantity_started,quantity_good,quantity_scrapped,quantity_reworked,status,started_at,finished_at,scheduled_finish_at,quality_reason_code,quality_reason,rolled_up_cost,is_demo_history,created_at", suppliers: "id,name,quoted_lead_days,payment_terms_days", purchaseOrders: "id,po_number,supplier_id,location_id,status,ordered_at,expected_at,received_at,due_at,amount,purchase_order_lines(item_id,quantity_ordered,quantity_received,unit_cost)", bom: "parent_item_id,component_item_id,quantity_per" };

async function allRows<T>(supabase: Client, table: string, select: string, order = "id"): Promise<T[]> {
  const rows: T[] = [];
  for (let offset = 0; ; offset += 1000) {
    let query = supabase.from(table).select(select).order(order);
    if (table === "inventory_by_location") query = query.order("location_id");
    if (table === "bom_lines") query = query.order("component_item_id");
    const { data, error } = await query.range(offset, offset + 999);
    if (error) throw new Error(`Could not load ${table.replaceAll("_", " ")}. ${error.message}`);
    if (!data) return rows;
    rows.push(...(data as unknown as T[]));
    if (data.length < 1000) return rows;
  }
}

// The existing live schema remains usable before the additive payment migration.
// Authentication/permission or network failures are not treated as a missing table.
async function optionalPayments(supabase: Client): Promise<ReportPayment[] | undefined> {
  const rows: ReportPayment[] = [];
  for (let offset = 0; ; offset += 1000) {
    const { data, error } = await supabase.from("supplier_payments").select("id,purchase_order_id,amount,payment_reference,paid_at").order("id").range(offset, offset + 999);
    if (error) {
      if (["42P01", "PGRST205"].includes(error.code)) return undefined;
      throw new Error(`Could not load supplier payments. ${error.message}`);
    }
    if (!data) return rows;
    rows.push(...data as ReportPayment[]);
    if (data.length < 1000) return rows;
  }
}

export function ReportsWorkspace({ supabase, isEmployee = false }: { supabase: Client; isEmployee?: boolean }) {
  const [data, setData] = useState<ReportData>(emptyData);
  const refreshVersion = useRef(0);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [updated, setUpdated] = useState<string | null>(null);
  const [section, setSection] = useState<Section>("finance");
  const [detail, setDetail] = useState<DetailKey | null>(null);
  const [stockView, setStockView] = useState<"active" | "low" | "all">("active");
  const [filters, setFilters] = useState<ReportFilters>(() => { const to = new Date().toISOString().slice(0, 10); const from = new Date(Date.now() - 179 * 86400000).toISOString().slice(0, 10); return { from, to, locationId: "", itemId: "", supplierId: "", granularity: "week" }; });
  const refresh = useCallback(async () => {
    const version = ++refreshVersion.current;
    setLoading(true); setError("");
    try {
      const [items, locations, orders, returns, entries, stock, workOrders, suppliers, purchaseOrders, bom, payments] = await Promise.all([
        allRows<ReportItem>(supabase, "items", columns.items), allRows<ReportLocation>(supabase, "locations", columns.locations),
        allRows<ReportOrder>(supabase, "sales_orders", columns.orders), allRows<ReportReturn>(supabase, "returns", columns.returns),
        allRows<ReportEntry>(supabase, "financial_entries", columns.entries), allRows<ReportStock>(supabase, "inventory_by_location", columns.stock, "item_id"),
        allRows<ReportWorkOrder>(supabase, "production_orders", columns.workOrders), allRows<ReportSupplier>(supabase, "suppliers", columns.suppliers),
        allRows<ReportPurchase>(supabase, "purchase_orders", columns.purchaseOrders), allRows<ReportBom>(supabase, "bom_lines", columns.bom, "parent_item_id"), optionalPayments(supabase),
      ]);
      if (version !== refreshVersion.current) return;
      setData({ items, locations, orders, returns, entries, stock, workOrders, suppliers, purchaseOrders, bom, payments }); setUpdated(new Date().toISOString());
    } catch (reason) { if (version === refreshVersion.current) setError(reason instanceof Error ? reason.message : "Reports could not be refreshed. Please try again."); }
    finally { if (version === refreshVersion.current) setLoading(false); }
  }, [supabase]);
  useEffect(() => {
    void refresh();
    let timer: ReturnType<typeof setTimeout>;
    const scheduleRefresh = () => { clearTimeout(timer); timer = setTimeout(() => void refresh(), 250); };
    let channel = supabase.channel("management-reports-live");
    for (const table of ["inventory", "sales_orders", "financial_entries", "returns", "purchase_orders", "production_orders", "suppliers", "supplier_payments", "items", "locations", "bom_lines"]) channel = channel.on("postgres_changes", { event: "*", schema: "public", table }, scheduleRefresh);
    channel.subscribe();
    const onFocus = () => { void refresh(); };
    window.addEventListener("focus",onFocus);
    const fallback = window.setInterval(() => { if(document.visibilityState === "visible") void refresh(); },15000);
    return () => { refreshVersion.current += 1; clearTimeout(timer); window.clearInterval(fallback); window.removeEventListener("focus",onFocus); void supabase.removeChannel(channel); };
  }, [refresh, supabase]);
  const validDates = validReportDates(filters);
  const report = useMemo(() => buildReports(data, filters), [data, filters]);
  const priorReport = useMemo(() => buildReports(data, previousPeriod(filters)), [data, filters]);
  // First posted financial entry: the start of the stored history used for fair comparisons.
  const historyStart = useMemo(() => data.entries.reduce<string | null>((first, entry) => { const date = String(entry.entry_date).slice(0, 10); return !first || date < first ? date : first; }, null), [data.entries]);
  const priorComplete = priorIsComplete(filters, historyStart);
  const items = new Map(data.items.map((item) => [item.id, item]));
  const locations = new Map(data.locations.map((location) => [location.id, location]));
  const scopeLabel = [filters.locationId ? locations.get(filters.locationId)?.name : "All locations", filters.itemId ? items.get(filters.itemId)?.name : "All products", filters.supplierId ? data.suppliers.find((supplier) => supplier.id === filters.supplierId)?.name : "All suppliers"].filter(Boolean).join(" · ");
  const setFilter = <K extends keyof ReportFilters>(key: K, value: ReportFilters[K]) => setFilters((current) => ({ ...current, [key]: value }));
  function exportReport() {
    let headers: string[], rows: (string | number | null)[][];
    if (section === "finance") { headers = ["From", "Through", "Net revenue", "Cost of goods sold", "Gross profit", "Recorded expenses", "Operating result"]; rows = [[filters.from, filters.to, report.revenue, report.cogs, report.grossProfit, report.expenses, report.operatingResult]]; }
    else if (section === "sales") { headers = ["SKU", "Product", "Net units", "Net revenue"]; rows = report.products.map((row) => [row.sku, row.name, row.units, row.revenue]); }
    else if (section === "inventory") { headers = ["SKU", "Product", "Location", "On hand", "Reserved", "Available", "Current valuation", "Reorder point", "Lead-time demand", "EOQ", "On order", "Suggested order", "Order by", "Replenishment status"]; rows = report.stock.map((row) => [row.sku, row.item_name, row.location_name, reportNumber(row.on_hand), reportNumber(row.reserved), reportNumber(row.available), row.inventoryValue, row.reorderPoint, row.leadDemand, row.eoq, row.onOrder, row.suggested, row.orderBy, row.replenishmentStatus]); }
    else if (section === "production") { headers = ["Build", "Product", "Location", "Status", "Started units", "Good units", "Scrapped units", "Reworked units", "Started at", "Target finish", "Finished at", "On time", "Quality reason code", "Quality details", "Total rolled-up cost", "Cost per good bike", "Fictional history"]; rows = report.production.workOrders.map((row) => [reportNumber(row.work_number), items.get(row.item_id)?.name ?? row.item_id, locations.get(row.location_id)?.name ?? row.location_id, row.status, reportNumber(row.quantity_started), reportNumber(row.quantity_good), reportNumber(row.quantity_scrapped), reportNumber(row.quantity_reworked), row.started_at, row.scheduled_finish_at, row.finished_at, row.finished_at&&row.scheduled_finish_at?(Date.parse(row.finished_at)<=Date.parse(row.scheduled_finish_at)?"Yes":"No"):null, row.quality_reason_code, row.quality_reason, reportNumber(row.rolled_up_cost), reportNumber(row.quantity_good)>0?reportNumber(row.rolled_up_cost)/reportNumber(row.quantity_good):null, row.is_demo_history?"Yes":"No"]); }
    else { headers = ["Supplier", "Orders", "Received orders", "On-time rate", "Quoted lead days", "Actual lead days", "Fill rate", "Recorded paid", "Owed", "Overdue", "Next due", "Rating"]; rows = report.supplierScores.map((row) => [row.name, row.orders, row.completedOrders, row.onTimeRate, reportNumber(row.quoted_lead_days), row.actualLeadDays, row.fillRate, row.paid, row.owed, row.overdue, row.nextDue, row.rating]); }
    const url = URL.createObjectURL(new Blob([reportsCsv(headers, rows)], { type: "text/csv;charset=utf-8;" }));
    const link = document.createElement("a"); link.href = url; link.download = `wasatch-${section}-${filters.from}-${filters.to}.csv`; link.click(); URL.revokeObjectURL(url);
  }
  return <section className="report-workspace" aria-label="Management reports" aria-busy={loading}>
    <header className="report-heading"><div><p className="report-eyebrow">BUSINESS INTELLIGENCE</p><h2>Know where the business stands.</h2><p>Follow sales, inventory, production, and supplier performance from the same operating records.</p></div><div className="report-heading-actions"><button type="button" onClick={() => void refresh()} disabled={loading}>{loading ? "Refreshing…" : "Refresh data"}</button><button type="button" className="report-primary" onClick={exportReport} disabled={loading || !validDates || Boolean(error)}>Export CSV</button></div></header>
    <div className="report-filter-panel"><label>From<input aria-label="Report start date" type="date" value={filters.from} max={filters.to} onChange={(event) => setFilter("from", event.target.value)}/></label><label>Through<input aria-label="Report end date" type="date" value={filters.to} min={filters.from} onChange={(event) => setFilter("to", event.target.value)}/></label><label>Location<select value={filters.locationId} onChange={(event) => setFilter("locationId", event.target.value)}><option value="">All locations</option>{data.locations.map((location) => <option key={location.id} value={location.id}>{location.name}</option>)}</select></label><label>Product<select value={filters.itemId} onChange={(event) => setFilter("itemId", event.target.value)}><option value="">All products</option>{data.items.map((item) => <option key={item.id} value={item.id}>{item.name}</option>)}</select></label><label>Supplier<select value={filters.supplierId} onChange={(event) => setFilter("supplierId", event.target.value)}><option value="">All suppliers</option>{data.suppliers.map((supplier) => <option key={supplier.id} value={supplier.id}>{supplier.name}</option>)}</select></label></div>
    {!validDates && <p className="report-error" role="alert">Choose a valid start and end date.</p>}{error && <p className="report-error" role="alert">{error} Displayed data may be from the previous refresh.</p>}
    <nav className="report-tabs" aria-label="Report categories">{([ ["finance", "Financial overview"], ["sales", "Sales & products"], ["inventory", "Inventory & replenishment"], ["production", "Production & quality"], ["suppliers", "Supplier scorecards"] ] as [Section, string][]).map(([id, name]) => <button key={id} type="button" aria-pressed={section === id} className={section === id ? "active" : ""} onClick={() => setSection(id)}>{name}</button>)}</nav>
    {loading && !updated ? <div className="report-empty" role="status">Loading the operating records behind your reports…</div> : error && !updated ? <p className="report-empty">Operating data is unavailable. Refresh to load the report.</p> : !validDates ? null : <>
      {["finance","sales"].includes(section)&&report.provisionalOrders>0&&<p className="report-snapshot-note">{report.provisionalOrders} paid {report.provisionalOrders===1?"order is":"orders are"} awaiting fulfillment. Their costs are provisional; fulfillment records the actual inventory cost.</p>}
      {section === "finance" && <>{isEmployee && <ManualInvoice supabase={supabase} onSaved={refresh}/>}<div className="report-kpis"><Metric onOpen={() => setDetail("revenue")} name="Net revenue" value={money(report.revenue)} detail="Posted sales less returns; excludes tax"/><Metric onOpen={() => setDetail("cogs")} name="Cost of goods sold" value={money(report.cogs)} detail="Posted costs less stock-return reversals"/><Metric onOpen={() => setDetail("grossProfit")} name="Gross profit" value={money(report.grossProfit)} detail={`${percent(report.margin)} gross margin`}/><Metric onOpen={() => setDetail("operating")} name="Operating result" value={money(report.operatingResult)} detail={`${money(report.expenses)} recorded expenses`}/></div><Panel title="Key ratios for decisions" subtitle="Compared with the prior period of the same length. Click any ratio to see the calculation and the records behind it."><KeyRatios report={report} prior={priorReport} complete={priorComplete} onOpen={setDetail}/></Panel><div className="report-split"><Panel title="Revenue and cost over time" extra={<select aria-label="Chart grouping" value={filters.granularity} onChange={(event) => setFilter("granularity", event.target.value as "day" | "week")}><option value="week">Weekly</option><option value="day">Daily</option></select>}><RevenueChart rows={report.trend}/></Panel><Panel title="Income statement (Profit & loss)"><IncomeStatement report={report} prior={priorReport} filters={filters} scope={scopeLabel} historyStart={historyStart} onOpen={setDetail}/>{!report.companyScope && <p className="report-footnote">Company expenses without a location/product reference are excluded from this scoped view ({money(report.unallocatedExpenses)} in this period). Choose all locations, products and suppliers to include them.</p>}</Panel></div></>}
      {section === "sales" && <><div className="report-kpis"><Metric onOpen={() => setDetail("revenue")} name="Net sales" value={money(report.revenue)} detail="After discounts and posted returns"/><Metric onOpen={() => setDetail("orders")} name="Booked orders" value={number(report.orderCount)} detail="Distinct orders with revenue posted in period"/><Metric onOpen={() => setDetail("units")} name="Net units" value={number(report.products.reduce((sum, item) => sum + item.units, 0))} detail="Posted sale quantities less returns"/><Metric onOpen={() => setDetail("averageOrder")} name="Average order" value={report.orderCount ? money(report.revenue / report.orderCount) : "—"} detail="Net revenue ÷ booked orders"/></div><Panel title="Top products" subtitle="Ranked by net revenue in the selected period. Returns can make a product's net revenue negative."><ReportTable headings={["Product", "SKU", "Net units", "Net revenue", "Revenue share"]} empty="No posted product sales match these filters.">{report.products.map((item) => <tr key={item.id}><td><strong>{item.name}</strong></td><td>{item.sku}</td><td>{number(item.units)}</td><td>{money(item.revenue)}</td><td><div className="report-mini-bar"><i style={{ width: `${Math.min(100, Math.max(0, Math.abs(item.revenue) / Math.max(1, Math.abs(report.revenue)) * 100))}%` }}/></div></td></tr>)}</ReportTable></Panel></>}
      {section === "inventory" && <><p className="report-snapshot-note">On-hand balances are current. Materials valued at {money(report.workInProcessValue)} are in active production, additional to on-hand stock. Finished bikes are replenished by building or transferring; parts are purchased for the warehouse.</p><p className="report-snapshot-note">Current stock snapshot · location, product and supplier filters apply. Date range affects demand estimates and period COGS, not the current stock balance.</p><div className="report-kpis"><Metric onOpen={() => setDetail("valuation")} name="On-hand inventory value" value={money(report.inventoryValue)} detail="Current on hand × weighted average cost"/><Metric onOpen={() => setDetail("available")} name="Available units" value={number(report.available)} detail={`${number(report.reserved)} reserved · ${number(report.onHand)} on hand`}/><Metric onOpen={() => setDetail("low")} name="Below reorder point" value={number(report.lowStock.length)} detail="Item/location bins needing review"/><Metric onOpen={() => setDetail("turnover")} name="Period turnover estimate" value={report.turnover === null ? "—" : `${number(report.turnover, 2)}×`} detail="Period COGS ÷ current inventory valuation"/></div><Panel title="Inventory value by location"><div className="report-location-bars">{report.locationValues.map((location) => <div key={location.id}><span>{location.name}<small>{number(location.units)} units</small></span><div><i style={{ width: `${report.inventoryValue > 0 ? location.value / report.inventoryValue * 100 : 0}%` }}/></div><strong>{money(location.value)}</strong></div>)}</div></Panel><Panel title="Inventory and replenishment" subtitle="EOQ uses annualized usage from the selected period plus stored ordering and holding costs. Component usage includes parent sales through the current BOM." extra={<select aria-label="Rows to show" value={stockView} onChange={(event) => setStockView(event.target.value as "active" | "low" | "all")}><option value="active">Active items ({report.stock.filter((row) => row.replenishmentEligible).length})</option><option value="low">Needs reorder ({report.lowStock.length})</option><option value="all">All bins incl. legacy ({report.stock.length})</option></select>}><ReportTable headings={["Product / location", "On hand", "Reserved", "Available", "Avg cost", "Valuation", "Days of supply", "Reorder point", "Lead-time demand", "EOQ", "On order", "Suggested", "Order by"]} empty={stockView === "low" ? "Nothing is below its reorder point for these filters." : "No inventory bins match these filters."}>{[...report.stock].filter((row) => stockView === "all" || (stockView === "low" ? row.low : row.replenishmentEligible)).sort((a, b) => Number(b.low) - Number(a.low) || a.item_name.localeCompare(b.item_name)).map((row) => <tr key={`${row.item_id}-${row.location_id}`}><td><strong>{row.item_name}</strong><small>{row.location_name}</small>{!row.replenishmentEligible && <small>{row.replenishmentStatus}</small>}</td><td>{number(reportNumber(row.on_hand))}</td><td>{number(reportNumber(row.reserved))}</td><td><span className={row.low ? "report-pill watch" : ""}>{number(reportNumber(row.available))}</span></td><td>{money(reportNumber(row.average_cost))}</td><td>{money(row.inventoryValue)}</td><td>{row.replenishmentEligible ? row.daysOfSupply === null ? "No sales" : `${number(row.daysOfSupply)} d` : "—"}</td><td>{optionalNumber(row.reorderPoint)}</td><td>{optionalNumber(row.leadDemand)}</td><td>{optionalNumber(row.eoq)}</td><td>{number(row.onOrder)}</td><td>{optionalNumber(row.suggested)}</td><td>{row.orderBy ? <span className={row.low || row.orderBy <= new Date().toISOString().slice(0, 10) ? "report-pill review" : ""}>{row.orderBy <= new Date().toISOString().slice(0, 10) ? `Order now (${row.orderBy})` : row.orderBy}</span> : "—"}</td></tr>)}</ReportTable></Panel><p className="report-footnote">Reorder point is the greater of the stored setting and lead-time demand. Suggested quantity nets available units and open PO units. Legacy generic parts with stored replacements and intentionally empty component storefront bins do not generate replenishment suggestions. Their stock and historical value remain included. Turnover uses current valuation as its denominator rather than a historical average balance.</p></>}
      {section === "production" && <><p className="report-snapshot-note">Build cohort: orders created in the selected period. Fictional history is labeled. Yield counts rework as a first-pass quality loss; on-time compares actual finish with the stored target.</p><div className="report-kpis"><Metric onOpen={() => setDetail("production")} name="Good output" value={number(report.production.good)} detail={`${report.production.completed} completed builds · ${number(report.production.started)} units started`}/><Metric onOpen={() => setDetail("production")} name="First-pass yield" value={percent(report.production.yield)} detail="Good ÷ good, scrap, and rework"/><Metric onOpen={() => setDetail("production")} name="Quality-loss units" value={number(report.production.qualityLosses)} detail={`${number(report.production.scrap)} scrapped · ${number(report.production.reworked)} reworked`}/><Metric onOpen={() => setDetail("production")} name="On-time builds" value={percent(report.production.onTimeRate)} detail={`${report.production.onTime} of ${report.production.scheduled} completed scheduled builds`}/><Metric onOpen={() => setDetail("production")} name="Incomplete orders" value={number(report.production.incomplete)} detail={`${report.production.overdueIncomplete} currently past target`}/><Metric onOpen={() => setDetail("production")} name="Average cycle" value={report.production.averageMinutes === null ? "—" : `${number(report.production.averageMinutes, 1)} min`} detail={report.production.unitsPerHour === null ? "No completed timed builds" : `${number(report.production.unitsPerHour, 1)} good units / build-hour`}/></div><Panel title="Production history"><ReportTable headings={["Build", "Product / location", "Status", "Started", "Good", "Scrapped", "Reworked", "Start / target / finish", "Quality reason", "Total / per-good cost"]} empty="No production orders match these filters.">{report.production.workOrders.map((row) => {const good=reportNumber(row.quantity_good),total=reportNumber(row.rolled_up_cost);return <tr key={row.id}><td>#{text(row.work_number)}{row.is_demo_history&&<small>Fictional history</small>}</td><td><strong>{items.get(row.item_id)?.name ?? "Historical item"}</strong><small>{locations.get(row.location_id)?.name ?? "—"}</small></td><td><span className="report-pill">{text(row.status)}</span>{row.finished_at&&row.scheduled_finish_at&&<small>{Date.parse(row.finished_at)<=Date.parse(row.scheduled_finish_at)?"On time":"Late"}</small>}</td><td>{number(reportNumber(row.quantity_started))}</td><td>{number(good)}</td><td>{number(reportNumber(row.quantity_scrapped))}</td><td>{number(reportNumber(row.quantity_reworked))}</td><td>{dateTime(row.started_at)}<small>Target {dateTime(row.scheduled_finish_at)}</small><small>Finish {dateTime(row.finished_at)}</small></td><td>{row.quality_reason_code?text(row.quality_reason_code):"—"}<small>{row.quality_reason}</small></td><td>{money(total)}<small>{good>0?`${money(total/good)} per good bike`:"No good output"}</small></td></tr>})}</ReportTable></Panel></>}
      {section === "suppliers" && <>{data.payments === undefined && <p className="report-snapshot-note">The supplier payment register is not installed yet. Balances currently use PO amounts and historical closed status.</p>}<p className="report-snapshot-note">PO cohort: orders placed in the selected period. Balances subtract current recorded payments. Historical closed POs without payment records are treated as settled.</p><div className="report-kpis"><Metric onOpen={() => setDetail("suppliers")} name="Suppliers in view" value={number(report.supplierScores.length)} detail={`${report.supplierScores.filter((row) => row.orders > 0).length} with purchase history in this period`}/><Metric onOpen={() => setDetail("owed")} name="Outstanding" value={money(report.supplierScores.reduce((sum, row) => sum + row.owed, 0))} detail="Current unpaid commitments for this PO cohort"/><Metric onOpen={() => setDetail("overdue")} name="Overdue" value={money(report.supplierScores.reduce((sum, row) => sum + row.overdue, 0))} detail="Open balances past their stored due date"/><Metric onOpen={() => setDetail("received")} name="Received orders" value={number(report.supplierScores.reduce((sum, row) => sum + row.completedOrders, 0))} detail="Orders with an actual receipt date"/></div><Panel title="Supplier scorecards" subtitle="Rating: 60% on-time delivery + 40% fill rate. Keep ≥90, Watch ≥70, Review <70. Future undelivered orders do not lower fill rate. No history is shown when receipt evidence is missing. Click a supplier to see each purchase order behind its numbers."><ReportTable headings={["Supplier", "POs / received", "On time", "Quoted / actual lead", "Fill rate", "Recorded paid", "Owed", "Overdue", "Next due", "Rating"]} empty="No suppliers match these filters.">{report.supplierScores.map((row) => <tr key={row.id} className="report-clickable-row" onClick={() => setDetail(`supplier:${row.id}`)}><td><strong>{row.name}</strong><small>Net {reportNumber(row.payment_terms_days)} terms</small></td><td>{row.orders} / {row.completedOrders}</td><td>{percent(row.onTimeRate)}</td><td>{number(reportNumber(row.quoted_lead_days))}d / {row.actualLeadDays === null ? "—" : `${number(row.actualLeadDays, 1)}d`}</td><td>{percent(row.fillRate)}</td><td>{money(row.paid)}</td><td>{money(row.owed)}</td><td>{money(row.overdue)}</td><td>{row.nextDue ?? "—"}</td><td><span className={`report-pill ${row.rating.toLowerCase().replaceAll(" ", "-")}`}>{row.score === null ? "No history" : `${row.score} · ${row.rating}`}</span></td></tr>)}</ReportTable></Panel></>}
    </>}
    {detail && <DetailDialog key={detail} detail={detail} report={report} filters={filters} supabase={supabase} onClose={() => setDetail(null)} onOpen={setDetail}/>}
    {updated && <p className="report-updated">Updated {new Date(updated).toLocaleTimeString()} · report dates use stored UTC calendar dates.</p>}
  </section>;
}
function dateTime(value: string | null) { return value ? new Date(value).toLocaleString() : "—"; }
function Metric({ name, value, detail, onOpen }: { name: string; value: string; detail: string; onOpen?: () => void }) {
  const body = <><p>{name}</p><strong>{value}</strong><small>{detail}</small>{onOpen && <span className="report-metric-link">See the records →</span>}</>;
  return onOpen ? <button type="button" className="report-metric report-metric-button" onClick={onOpen} aria-label={`${name}: ${value}. Show the records behind this number`}>{body}</button> : <article className="report-metric">{body}</article>;
}
function Panel({ title, subtitle, extra, children }: { title: string; subtitle?: string; extra?: ReactNode; children: ReactNode }) { return <article className="report-panel"><header><div><h3>{title}</h3>{subtitle && <p>{subtitle}</p>}</div>{extra}</header>{children}</article>; }
function ReportTable({ headings, children, empty }: { headings: string[]; children: ReactNode[]; empty: string }) { return children.length ? <div className="report-table-wrap"><table><thead><tr>{headings.map((heading) => <th key={heading}>{heading}</th>)}</tr></thead><tbody>{children}</tbody></table></div> : <p className="report-empty">{empty}</p>; }
function RevenueChart({ rows }: { rows: { date: string; revenue: number; cogs: number }[] }) {
  if (!rows.length) return <p className="report-empty">No financial postings match these filters.</p>;
  const maximum = Math.max(...rows.flatMap((row) => [row.revenue, row.cogs]), 1);
  const minimum = Math.min(...rows.flatMap((row) => [row.revenue, row.cogs]), 0);
  const range = maximum - minimum;
  const y = (value: number) => 20 + (maximum - value) / range * 180;
  const zero = y(0), width = 560 / rows.length, labelEvery = Math.max(1, Math.ceil(rows.length / 6));
  return <><div className="report-chart-legend"><span><i/>Net revenue</span><span><i/>Cost of goods sold</span></div><svg className="report-chart" viewBox="0 0 640 240" role="img" aria-label="Net revenue and cost of goods sold by selected calendar period"><line x1="58" x2="625" y1={zero} y2={zero} stroke="#ccd6df"/><text x="5" y="23">{compactMoney(maximum)}</text><text x="5" y="203">{compactMoney(minimum)}</text>{rows.map((row, index) => { const x = 62 + index * width; return <g key={row.date}><rect x={x} y={Math.min(zero, y(row.revenue))} width={Math.max(1, width * .34)} height={Math.max(.5, Math.abs(zero - y(row.revenue)))} fill="#557b97"><title>{row.date} net revenue: {money(row.revenue)}</title></rect><rect x={x + width * .38} y={Math.min(zero, y(row.cogs))} width={Math.max(1, width * .34)} height={Math.max(.5, Math.abs(zero - y(row.cogs)))} fill="#c5d1db"><title>{row.date} cost: {money(row.cogs)}</title></rect>{index % labelEvery === 0 && <text x={x} y="226">{row.date.slice(5)}</text>}</g>; })}</svg></>;
}
function compactMoney(value: number) { return new Intl.NumberFormat("en-US", { style: "currency", currency: "USD", notation: "compact", maximumFractionDigits: 1 }).format(value); }

function ManualInvoice({ supabase, onSaved }: { supabase: Client; onSaved: () => Promise<void> }) {
  const [saving, setSaving] = useState(false);
  const [message, setMessage] = useState("");
  return <details className="panel"><summary>Add transaction</summary>
    <form onSubmit={async event => {
      event.preventDefault();
      const form = event.currentTarget;
      const fields = new FormData(form);
      setSaving(true);
      setMessage("");
      try {
        const { error } = await supabase.rpc("record_manual_invoice", {
          p_invoice: String(fields.get("invoice")).trim(),
          p_date: fields.get("date"),
          p_amount: Number(fields.get("amount"))
        });
        if (error) { setMessage(error.message); return; }
        form.reset();
        setMessage("Transaction saved to company revenue.");
        await onSaved();
      } catch { setMessage("Could not confirm the save. Refresh Reports and check the invoice number before retrying."); }
      finally { setSaving(false); }
    }}>
      <p>Record paid Stripe invoice revenue that is missing from the company report. An exchange already included in revenue should be recorded only once.</p>
      <label>Stripe invoice number<input name="invoice" required maxLength={100}/></label>
      <label>Payment date<input name="date" type="date" required/></label>
      <label>Revenue excluding sales tax (USD)<input name="amount" type="number" min="0.01" step="0.01" required/></label>
      <button type="submit" disabled={saving}>{saving ? "Saving…" : "Save transaction"}</button>
      <p role="status">{message}</p>
    </form>
  </details>;
}
