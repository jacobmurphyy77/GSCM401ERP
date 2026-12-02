export type ReportNumber = number | string | null;
export type ReportItem = { id: string; sku: string; name: string; item_type: string; supplier_id: string | null; lead_time_days: ReportNumber; reorder_point: ReportNumber; ordering_cost: ReportNumber; annual_holding_cost: ReportNumber; compatible_bike_id?: string | null; component_family?: string | null; legacy_component_id?: string | null };
export type ReportLocation = { id: string; name: string; city: string; location_type: string };
export type ReportLine = { item_id: string; quantity: ReportNumber; unit_price: ReportNumber; unit_cost: ReportNumber };
export type ReportOrder = { id: string; order_number: ReportNumber; location_id: string; status: string; payment_status: string; requested_at: string; subtotal: ReportNumber; discount_amount: ReportNumber; sales_order_lines: ReportLine[] };
export type ReportReturn = { id: string; order_id: string; item_id: string; location_id: string; quantity: ReportNumber; created_at: string };
export type ReportEntry = { id: string; entry_date: string; account: string; debit: ReportNumber; credit: ReportNumber; reference_type: string; reference_id: string | null; location_id?: string | null; item_id?: string | null };
export type ReportStock = { item_id: string; item_name: string; sku: string; location_id: string; location_name: string; on_hand: ReportNumber; reserved: ReportNumber; available: ReportNumber; average_cost: ReportNumber };
export type ReportWorkOrder = { id: string; work_number: ReportNumber; item_id: string; location_id: string; quantity_started: ReportNumber; quantity_good: ReportNumber; quantity_scrapped: ReportNumber; quantity_reworked: ReportNumber; status: string; started_at: string | null; finished_at: string | null; scheduled_finish_at: string | null; quality_reason_code: string | null; quality_reason: string | null; rolled_up_cost: ReportNumber; is_demo_history: boolean; created_at: string };
export type ReportSupplier = { id: string; name: string; quoted_lead_days: ReportNumber; payment_terms_days: ReportNumber };
export type ReportPurchase = { id: string; po_number: ReportNumber; supplier_id: string; location_id: string; status: string; ordered_at: string; expected_at: string; received_at: string | null; due_at: string | null; amount: ReportNumber; purchase_order_lines: { item_id: string; quantity_ordered: ReportNumber; quantity_received: ReportNumber; unit_cost: ReportNumber }[] };
export type ReportPayment = { id: string; purchase_order_id: string; amount: ReportNumber; payment_reference: string; paid_at: string };
export type ReportBom = { parent_item_id: string; component_item_id: string; quantity_per: ReportNumber };
export type ReportData = { items: ReportItem[]; locations: ReportLocation[]; orders: ReportOrder[]; returns: ReportReturn[]; entries: ReportEntry[]; stock: ReportStock[]; workOrders: ReportWorkOrder[]; suppliers: ReportSupplier[]; purchaseOrders: ReportPurchase[]; payments?: ReportPayment[]; bom: ReportBom[] };
export type ReportLedgerRow = { id: string; date: string; account: string; referenceType: string; reference: string; location: string; debit: number; credit: number; amount: number };
export type ReportBookedOrder = { id: string; orderNumber: number; date: string; location: string; revenue: number; units: number };
export type ReportPurchaseRow = { id: string; poNumber: number; status: string; location: string; orderedAt: string; expectedAt: string; receivedAt: string | null; quotedLeadDays: number; actualLeadDays: number | null; daysLate: number | null; ordered: number; received: number; amount: number; paid: number; owed: number; dueAt: string | null };
export type ReportFilters = { from: string; to: string; locationId: string; itemId: string; supplierId: string; granularity: "day" | "week" };
export const reportNumber = (value: ReportNumber | undefined) => Number(value ?? 0) || 0;
const round = (value: number) => Math.round((value + Number.EPSILON) * 100) / 100;
const dayMs = 86400000;
// Collecting/remitting sales tax changes a liability, never operating expense.
export const isReportExpense = (account: string) => account.replaceAll(" ", "").toLowerCase() !== "salestaxpayable" && account.includes("Expense");
const day = (value: string) => value.slice(0, 10);
export const validReportDates = (filters: Pick<ReportFilters, "from" | "to">) => Boolean(/^\d{4}-\d{2}-\d{2}$/.test(filters.from) && /^\d{4}-\d{2}-\d{2}$/.test(filters.to) && Number.isFinite(Date.parse(filters.from)) && Number.isFinite(Date.parse(filters.to)) && filters.from <= filters.to);
export const isInReportPeriod = (date: string | null, filters: Pick<ReportFilters, "from" | "to">) => Boolean(validReportDates(filters) && date && day(date) >= filters.from && day(date) <= filters.to);
export const reportPeriodDays = (filters: Pick<ReportFilters, "from" | "to">) => validReportDates(filters) ? Math.max(1, Math.round((Date.parse(filters.to) - Date.parse(filters.from)) / dayMs) + 1) : 1;
export function reportPeriodKey(date: string, granularity: ReportFilters["granularity"]) {
  const value = new Date(`${day(date)}T00:00:00Z`);
  if (granularity === "week") value.setUTCDate(value.getUTCDate() - ((value.getUTCDay() + 6) % 7));
  return value.toISOString().slice(0, 10);
}

// Allocate each saved posting in whole cents before filtering. The remainder
// follows the largest fractional shares, with stable item IDs breaking ties.
// Product views therefore add back to the company posting and its drill-down.
function allocatePosting(amount: number, lines: ReportLine[], cost: boolean) {
  const cents = Math.round(Math.abs(amount) * 100), sign = amount < 0 ? -1 : 1;
  const weights = lines.map(line => Math.max(0, reportNumber(line.quantity) * reportNumber(cost ? line.unit_cost : line.unit_price)));
  const total = weights.reduce((sum, weight) => sum + weight, 0);
  const shares = lines.map((line, index) => {
    const exact = cents * (total ? weights[index] / total : 1 / lines.length);
    return { itemId: line.item_id, cents: Math.floor(exact), remainder: exact - Math.floor(exact), index };
  });
  const remaining = cents - shares.reduce((sum, share) => sum + share.cents, 0);
  const ranked = [...shares].sort((a, b) => b.remainder - a.remainder || a.itemId.localeCompare(b.itemId) || a.index - b.index);
  for (let index = 0; index < remaining && ranked.length; index++) ranked[index % ranked.length].cents++;
  const allocated = new Map<string, number>();
  for (const share of shares) allocated.set(share.itemId, round((allocated.get(share.itemId) ?? 0) + sign * share.cents / 100));
  return allocated;
}

export function buildReports(data: ReportData, filters: ReportFilters, today = new Date().toISOString().slice(0, 10)) {
  const itemMap = new Map(data.items.map((item) => [item.id, item]));
  const orderMap = new Map(data.orders.map((order) => [order.id, order]));
  const returnMap = new Map(data.returns.map((entry) => [entry.id, entry]));
  const matchesItem = (itemId: string) => (!filters.itemId || itemId === filters.itemId) && (!filters.supplierId || itemMap.get(itemId)?.supplier_id === filters.supplierId);
  const matchesLocation = (locationId: string) => !filters.locationId || locationId === filters.locationId;
  const hasItemScope = Boolean(filters.itemId || filters.supplierId);
  const companyScope = !hasItemScope && !filters.locationId;
  const productMap = new Map<string, { id: string; name: string; sku: string; revenue: number; units: number }>();
  const trend = new Map<string, { date: string; revenue: number; cogs: number }>();
  const bookedOrders = new Set<string>();
  const salePosting = (entry: ReportEntry) => ["demo_sale", "pos_revenue", "online_order_revenue"].includes(entry.reference_type);
  const demand = new Map<string, number>();
  const locationName = (locationId: string | undefined) => data.locations.find((location) => location.id === locationId)?.name ?? "—";
  const ledger: ReportLedgerRow[] = [];
  const itemCogs = new Map<string, number>();
  const bookedOrderRows = new Map<string, ReportBookedOrder>();
  let revenue = 0, cogs = 0, expenses = 0, unallocatedExpenses = 0;
  const addProduct = (itemId: string, amount: number, units: number) => {
    const item = itemMap.get(itemId);
    const row = productMap.get(itemId) ?? { id: itemId, name: item?.name ?? "Historical product", sku: item?.sku ?? "—", revenue: 0, units: 0 };
    row.revenue += amount; row.units += units; productMap.set(itemId, row);
  };
  for (const entry of data.entries) {
    if (!isInReportPeriod(entry.entry_date, filters)) continue;
    const amount = entry.account === "Revenue" ? reportNumber(entry.credit) - reportNumber(entry.debit) : reportNumber(entry.debit) - reportNumber(entry.credit);
    const returned = entry.reference_id ? returnMap.get(entry.reference_id) : undefined;
    const order = returned ? orderMap.get(returned.order_id) : entry.reference_id ? orderMap.get(entry.reference_id) : undefined;
    const allocation = order && !returned ? allocatePosting(amount, order.sales_order_lines, entry.account === "Cost of Goods Sold") : undefined;
    let fraction = 1;
    let selectedLines: ReportLine[] = [];
    if (returned) {
      if (!matchesLocation(order?.location_id ?? returned.location_id) || !matchesItem(returned.item_id)) continue;
    } else if (order) {
      if (!matchesLocation(order.location_id)) continue;
      selectedLines = order.sales_order_lines.filter((line) => matchesItem(line.item_id));
      if (hasItemScope) {
        const allocated = round(selectedLines.reduce((sum, line) => sum + (allocation?.get(line.item_id) ?? 0), 0));
        fraction = amount ? allocated / amount : 0;
      }
    } else if (entry.location_id) {
      if (!matchesLocation(entry.location_id) || (hasItemScope && (!entry.item_id || !matchesItem(entry.item_id)))) continue;
    } else if (!companyScope) {
      if (isReportExpense(entry.account)) unallocatedExpenses += amount;
      continue;
    }
    const scoped = round(amount * fraction);
    if (entry.account === "Revenue" || entry.account === "Cost of Goods Sold" || isReportExpense(entry.account)) {
      ledger.push({ id: entry.id, date: day(entry.entry_date), account: entry.account, referenceType: entry.reference_type,
        reference: returned ? `Return · order #${orderMap.get(returned.order_id)?.order_number ?? "—"}` : order ? `Order #${order.order_number}` : entry.reference_type.replaceAll("_", " "),
        location: locationName(order?.location_id ?? entry.location_id ?? returned?.location_id), debit: round(reportNumber(entry.debit) * fraction), credit: round(reportNumber(entry.credit) * fraction), amount: round(scoped) });
    }
    if (entry.account === "Cost of Goods Sold") {
      if (returned) itemCogs.set(returned.item_id, (itemCogs.get(returned.item_id) ?? 0) + scoped);
      else if (order) {
        for (const line of selectedLines) itemCogs.set(line.item_id, (itemCogs.get(line.item_id) ?? 0) + (allocation?.get(line.item_id) ?? 0));
      }
    }
    if (entry.account === "Revenue" || entry.account === "Cost of Goods Sold") {
      const key = reportPeriodKey(entry.entry_date, filters.granularity);
      const bucket = trend.get(key) ?? { date: key, revenue: 0, cogs: 0 };
      if (entry.account === "Revenue") { revenue += scoped; bucket.revenue += scoped; }
      else { cogs += scoped; bucket.cogs += scoped; }
      trend.set(key, bucket);
    } else if (isReportExpense(entry.account)) expenses += scoped;
    if (entry.account !== "Revenue") continue;
    if (returned) addProduct(returned.item_id, scoped, entry.reference_type === "return_revenue" && amount < 0 ? -reportNumber(returned.quantity) : 0);
    else if (order) {
      if (amount > 0 && selectedLines.length && salePosting(entry)) {
        bookedOrders.add(order.id);
        const booked = bookedOrderRows.get(order.id) ?? { id: order.id, orderNumber: reportNumber(order.order_number), date: day(entry.entry_date), location: locationName(order.location_id), revenue: 0, units: 0 };
        booked.revenue = round(booked.revenue + scoped); booked.units += selectedLines.reduce((sum, line) => sum + reportNumber(line.quantity), 0); bookedOrderRows.set(order.id, booked);
      }
      for (const line of selectedLines) {
        addProduct(line.item_id, allocation?.get(line.item_id) ?? 0, salePosting(entry) ? reportNumber(line.quantity) : 0);
      }
    }
  }

  // Build demand for each bin before applying display filters. A company-wide
  // view must not reuse the whole company's demand for every individual city.
  const demandKey = (itemId: string, locationId: string) => `${itemId}:${locationId}`;
  const addDemand = (itemId: string, salesLocationId: string, quantity: number) => {
    const item = itemMap.get(itemId), pickup = data.locations.find(location => location.id === salesLocationId);
    if (!item || !pickup) return;
    const warehouse = data.locations.find(location => location.city === pickup.city && location.location_type === "warehouse");
    const source = item.item_type === "component" ? warehouse?.id : pickup.id;
    if (source) { const key = demandKey(itemId, source); demand.set(key, (demand.get(key) ?? 0) + quantity); }
    if (item.item_type === "bike" && warehouse) for (const recipe of data.bom.filter(line => line.parent_item_id === itemId)) {
      const key = demandKey(recipe.component_item_id, warehouse.id);
      demand.set(key, (demand.get(key) ?? 0) + quantity * reportNumber(recipe.quantity_per));
    }
  };
  for (const entry of data.entries) {
    if (entry.account !== "Revenue" || !entry.reference_id || !isInReportPeriod(entry.entry_date, filters)) continue;
    const returned = returnMap.get(entry.reference_id);
    if (returned) {
      const original = orderMap.get(returned.order_id);
      if (original && entry.reference_type === "return_revenue" && reportNumber(entry.debit) > reportNumber(entry.credit)) addDemand(returned.item_id, original.location_id, -reportNumber(returned.quantity));
      continue;
    }
    const order = orderMap.get(entry.reference_id);
    if (order && salePosting(entry)) for (const line of order.sales_order_lines) addDemand(line.item_id, order.location_id, reportNumber(line.quantity));
  }
  const variants = data.items.filter((item) => item.item_type === "component" && item.compatible_bike_id);
  const knownFamilies = new Set(["FRAME", "WHEEL", "TIRE", "BRAKE", "DRIVE", "SEAT", "BAR"]);
  const replacedGeneric = (item: ReportItem | undefined) => Boolean(item && item.item_type === "component" && !item.compatible_bike_id && variants.some((variant) =>
    variant.legacy_component_id === item.id || (item.component_family && knownFamilies.has(item.component_family) && item.sku === `PART-${item.component_family}` && variant.component_family === item.component_family)));
  const stock = data.stock.filter((row) => matchesLocation(row.location_id) && matchesItem(row.item_id)).map((row) => {
    const item = itemMap.get(row.item_id);
    const annualDemand = Math.max(0, demand.get(demandKey(row.item_id, row.location_id)) ?? 0) / reportPeriodDays(filters) * 365;
    const leadDemand = Math.ceil(annualDemand / 365 * reportNumber(item?.lead_time_days));
    const reorderPoint = Math.max(reportNumber(item?.reorder_point), leadDemand);
    const eoq = item && reportNumber(item.annual_holding_cost) > 0 ? Math.ceil(Math.sqrt(2 * annualDemand * reportNumber(item.ordering_cost) / reportNumber(item.annual_holding_cost))) : 0;
    const onOrder = data.purchaseOrders.filter((po) => po.location_id === row.location_id && !["closed", "cancelled", "received"].includes(po.status)).reduce((sum, po) => sum + po.purchase_order_lines.filter((line) => line.item_id === row.item_id).reduce((n, line) => n + Math.max(0, reportNumber(line.quantity_ordered) - reportNumber(line.quantity_received)), 0), 0);
    const emptyComponentStorefront = item?.item_type === "component" && data.locations.find((location) => location.id === row.location_id)?.location_type === "storefront" && reportNumber(row.on_hand) === 0 && reportNumber(row.reserved) === 0 && onOrder === 0;
    const productionStaging = item?.item_type === "bike" && data.locations.find(location => location.id === row.location_id)?.location_type === "warehouse";
    const replenishmentStatus = replacedGeneric(item) ? "Legacy — use bike-specific part" : emptyComponentStorefront ? "Fulfilled from warehouse" : productionStaging ? "Production staging — plan from storefront demand" : "Active";
    const replenishmentEligible = replenishmentStatus === "Active";
    const dailyDemand = annualDemand / 365;
    const daysOfSupply = dailyDemand > 0 ? Math.floor(Math.max(0, reportNumber(row.available)) / dailyDemand) : null;
    return { ...row, inventoryValue: round(reportNumber(row.on_hand) * reportNumber(row.average_cost)), replenishmentStatus, replenishmentEligible, low: replenishmentEligible && reportNumber(row.available) < reorderPoint, reorderPoint: replenishmentEligible ? reorderPoint : null, leadDemand: replenishmentEligible ? leadDemand : null, eoq: replenishmentEligible ? eoq : null, onOrder, suggested: replenishmentEligible ? Math.max(0, reorderPoint - reportNumber(row.available) - onOrder) : null, annualDemand: replenishmentEligible ? round(annualDemand) : null, daysOfSupply: replenishmentEligible ? daysOfSupply : null, leadTimeDays: reportNumber(item?.lead_time_days), orderBy: replenishmentEligible && (daysOfSupply !== null || reportNumber(row.available) < reorderPoint) ? new Date(Date.parse(`${today}T00:00:00Z`) + ((daysOfSupply ?? 0) - (daysOfSupply === null ? 0 : reportNumber(item?.lead_time_days))) * dayMs).toISOString().slice(0, 10) : null };
  });
  const inventoryValue = stock.reduce((sum, row) => sum + row.inventoryValue, 0);
  const locationValues = data.locations.filter((location) => matchesLocation(location.id)).map((location) => ({ ...location, value: round(stock.filter((row) => row.location_id === location.id).reduce((sum, row) => sum + row.inventoryValue, 0)), units: stock.filter((row) => row.location_id === location.id).reduce((sum, row) => sum + reportNumber(row.on_hand), 0) }));

  const workOrders = data.workOrders.filter((row) => isInReportPeriod(row.created_at, filters) && matchesLocation(row.location_id) && matchesItem(row.item_id));
  const completed = workOrders.filter((row) => row.finished_at && row.status === "completed");
  const incomplete = workOrders.filter((row) => row.status !== "completed");
  const good = completed.reduce((sum, row) => sum + reportNumber(row.quantity_good), 0);
  const scrap = completed.reduce((sum, row) => sum + reportNumber(row.quantity_scrapped), 0);
  const reworked = completed.reduce((sum, row) => sum + reportNumber(row.quantity_reworked), 0);
  const accounted = good + scrap + reworked;
  const scheduled = completed.filter((row) => row.scheduled_finish_at);
  const onTime = scheduled.filter((row) => Date.parse(row.finished_at!) <= Date.parse(row.scheduled_finish_at!)).length;
  const overdueIncomplete = incomplete.filter((row) => row.scheduled_finish_at && row.status !== "cancelled" && Date.parse(row.scheduled_finish_at) < Date.parse(`${today}T23:59:59Z`)).length;
  const elapsed = completed.flatMap((row) => { const minutes = row.started_at && row.finished_at ? (Date.parse(row.finished_at) - Date.parse(row.started_at)) / 60000 : 0; return minutes > 0 ? [{ minutes, good: reportNumber(row.quantity_good) }] : []; });
  const elapsedMinutes = elapsed.reduce((sum, row) => sum + row.minutes, 0);
  const production = { workOrders, completed: completed.length, incomplete: incomplete.length, overdueIncomplete, started: workOrders.reduce((sum, row) => sum + reportNumber(row.quantity_started), 0), good, scrap, reworked, qualityLosses: scrap + reworked, yield: accounted ? good / accounted : null, scrapRate: accounted ? scrap / accounted : null, reworkRate: accounted ? reworked / accounted : null, onTime, scheduled: scheduled.length, onTimeRate: scheduled.length ? onTime / scheduled.length : null, averageMinutes: elapsed.length ? elapsedMinutes / elapsed.length : null, unitsPerHour: elapsedMinutes ? elapsed.reduce((sum, row) => sum + row.good, 0) / elapsedMinutes * 60 : null };

  const supplierScores = data.suppliers.filter((supplier) => !filters.supplierId || supplier.id === filters.supplierId).map((supplier) => {
    const purchases = data.purchaseOrders.filter((po) => po.supplier_id === supplier.id && po.status !== "cancelled" && isInReportPeriod(po.ordered_at, filters) && matchesLocation(po.location_id) && (!filters.itemId || po.purchase_order_lines.some((line) => line.item_id === filters.itemId)));
    const receipts = purchases.filter((po) => Boolean(po.received_at));
    const onTime = receipts.filter((po) => po.received_at! <= po.expected_at).length;
    const actualLead = receipts.reduce((sum, po) => sum + (Date.parse(po.received_at!) - Date.parse(po.ordered_at)) / dayMs, 0);
    let ordered = 0, received = 0, owed = 0, overdue = 0, paid = 0;
    const dueDates: string[] = [];
    const purchaseRows: ReportPurchaseRow[] = [];
    let purchased = 0;
    for (const po of purchases) {
      const lines = po.purchase_order_lines.filter((line) => !filters.itemId || line.item_id === filters.itemId);
      if (po.received_at || ["received", "closed"].includes(po.status) || po.expected_at < today) {
        ordered += lines.reduce((sum, line) => sum + reportNumber(line.quantity_ordered), 0);
        received += lines.reduce((sum, line) => sum + reportNumber(line.quantity_received), 0);
      }
      const whole = po.purchase_order_lines.reduce((sum, line) => sum + reportNumber(line.quantity_ordered) * reportNumber(line.unit_cost), 0);
      const selected = lines.reduce((sum, line) => sum + reportNumber(line.quantity_ordered) * reportNumber(line.unit_cost), 0);
      const fraction = filters.itemId ? (whole ? selected / whole : 0) : 1;
      const payments = (data.payments ?? []).filter((payment) => payment.purchase_order_id === po.id);
      const paidAmount = payments.reduce((sum, payment) => sum + Math.round(reportNumber(payment.amount) * 100), 0) / 100;
      paid += paidAmount * fraction;
      // Historical closed POs without a payment register are already settled.
      // Once a PO has payment rows its actual recorded amounts determine balance.
      const balance = po.status === "closed" && !payments.length ? 0 : Math.max(0, reportNumber(po.amount) - paidAmount) * fraction;
      owed += balance; purchased += reportNumber(po.amount) * fraction;
      // Terms start on receipt; an unreceived PO has no invented invoice due date.
      const due = po.due_at ?? null;
      if (balance > 0 && due) { dueDates.push(due); if (due < today) overdue += balance; }
      const actual = po.received_at ? Math.round((Date.parse(po.received_at) - Date.parse(po.ordered_at)) / dayMs) : null;
      purchaseRows.push({ id: po.id, poNumber: reportNumber(po.po_number), status: po.status, location: locationName(po.location_id), orderedAt: day(po.ordered_at), expectedAt: day(po.expected_at), receivedAt: po.received_at ? day(po.received_at) : null,
        quotedLeadDays: reportNumber(supplier.quoted_lead_days), actualLeadDays: actual, daysLate: po.received_at ? Math.round((Date.parse(po.received_at) - Date.parse(po.expected_at)) / dayMs) : null,
        ordered: lines.reduce((sum, line) => sum + reportNumber(line.quantity_ordered), 0), received: lines.reduce((sum, line) => sum + reportNumber(line.quantity_received), 0), amount: round(reportNumber(po.amount) * fraction), paid: round(paidAmount * fraction), owed: round(balance), dueAt: balance > 0 ? due : null });
    }
    const onTimeRate = receipts.length ? onTime / receipts.length : null;
    const fillRate = ordered ? received / ordered : null;
    const score = onTimeRate === null || fillRate === null ? null : Math.round((onTimeRate * .6 + Math.min(fillRate, 1) * .4) * 100);
    return { ...supplier, orders: purchases.length, completedOrders: receipts.length, onTimeRate, actualLeadDays: receipts.length ? actualLead / receipts.length : null, fillRate, paid: round(paid), owed: round(owed), overdue: round(overdue), nextDue: dueDates.sort()[0] ?? null, score, rating: score === null ? "No history" : score >= 90 ? "Keep" : score >= 70 ? "Watch" : "Review", purchases: purchaseRows.sort((a, b) => b.orderedAt.localeCompare(a.orderedAt)), purchased: round(purchased) };
  });
  const provisionalOrders = [...bookedOrders].filter(id => orderMap.get(id)?.status === "confirmed" && orderMap.get(id)?.payment_status === "paid").length;
  const workInProcessValue = round(data.workOrders.filter(work => ["released", "in_progress"].includes(work.status) && matchesLocation(work.location_id) && matchesItem(work.item_id)).reduce((sum, work) => sum + reportNumber(work.rolled_up_cost), 0));
  // Decision ratios: every input is a figure already shown elsewhere in the reports.
  const periodDays = reportPeriodDays(filters);
  const revenueRows = ledger.filter((row) => row.account === "Revenue");
  const grossSales = round(revenueRows.reduce((sum, row) => sum + (row.amount > 0 ? row.amount : 0), 0));
  const returnsAmount = round(revenueRows.reduce((sum, row) => sum + (row.amount < 0 ? -row.amount : 0), 0));
  const productProfit = [...productMap.values()].map((row) => {
    const itemCost = round(itemCogs.get(row.id) ?? 0);
    const value = round(stock.filter((bin) => bin.item_id === row.id).reduce((sum, bin) => sum + bin.inventoryValue, 0));
    const onHandUnits = stock.filter((bin) => bin.item_id === row.id).reduce((sum, bin) => sum + reportNumber(bin.on_hand), 0);
    const profit = round(row.revenue - itemCost);
    return { id: row.id, name: row.name, sku: row.sku, units: row.units, revenue: round(row.revenue), cogs: itemCost, grossProfit: profit, margin: row.revenue ? profit / row.revenue : null, value, onHand: onHandUnits,
      gmroi: value ? profit * 365 / periodDays / value : null, sellThrough: row.units + onHandUnits > 0 ? row.units / (row.units + onHandUnits) : null };
  }).sort((a, b) => b.grossProfit - a.grossProfit);
  const unitsSold = [...productMap.values()].reduce((sum, row) => sum + row.units, 0);
  const onHandTotal = stock.reduce((sum, row) => sum + reportNumber(row.on_hand), 0);
  const allPurchases = supplierScores.flatMap((row) => row.purchases);
  const receivedPurchases = allPurchases.filter((row) => row.receivedAt);
  const purchasedTotal = round(supplierScores.reduce((sum, row) => sum + row.purchased, 0));
  const owedTotal = round(supplierScores.reduce((sum, row) => sum + row.owed, 0));
  const turnoverValue = inventoryValue ? cogs / inventoryValue : null;
  const ratios = {
    grossMargin: revenue ? (revenue - cogs) / revenue : null,
    gmroi: inventoryValue ? (revenue - cogs) * 365 / periodDays / inventoryValue : null,
    annualTurnover: turnoverValue === null ? null : turnoverValue * 365 / periodDays,
    daysOfInventory: turnoverValue ? periodDays / turnoverValue : null,
    sellThrough: unitsSold + onHandTotal > 0 ? unitsSold / (unitsSold + onHandTotal) : null,
    returnRate: grossSales ? returnsAmount / grossSales : null,
    supplierOnTime: receivedPurchases.length ? receivedPurchases.filter((row) => (row.daysLate ?? 0) <= 0).length / receivedPurchases.length : null,
    daysPayable: purchasedTotal ? owedTotal / (purchasedTotal / periodDays) : null,
    unitsSold, onHandTotal, receivedPurchases: receivedPurchases.length, onTimePurchases: receivedPurchases.filter((row) => (row.daysLate ?? 0) <= 0).length, purchasedTotal, owedTotal,
  };
  return { provisionalOrders, workInProcessValue, grossSales, returnsAmount, productProfit, ratios, revenue: round(revenue), cogs: round(cogs), expenses: round(expenses), grossProfit: round(revenue - cogs), operatingResult: round(revenue - cogs - expenses), margin: revenue ? (revenue - cogs) / revenue : null, orderCount: bookedOrders.size, products: [...productMap.values()].map((row) => ({ ...row, revenue: round(row.revenue) })).sort((a, b) => b.revenue - a.revenue), trend: [...trend.values()].sort((a, b) => a.date.localeCompare(b.date)).map((row) => ({ ...row, revenue: round(row.revenue), cogs: round(row.cogs) })), stock, inventoryValue: round(inventoryValue), lowStock: stock.filter((row) => row.low), onHand: stock.reduce((sum, row) => sum + reportNumber(row.on_hand), 0), reserved: stock.reduce((sum, row) => sum + reportNumber(row.reserved), 0), available: stock.reduce((sum, row) => sum + reportNumber(row.available), 0), turnover: inventoryValue ? cogs / inventoryValue : null, annualizedTurnover: inventoryValue ? cogs / inventoryValue * 365 / reportPeriodDays(filters) : null, periodDays: reportPeriodDays(filters), locationValues,
    ledger: ledger.sort((a, b) => b.date.localeCompare(a.date) || a.account.localeCompare(b.account)), bookedOrders: [...bookedOrderRows.values()].sort((a, b) => b.date.localeCompare(a.date) || b.orderNumber - a.orderNumber),
    itemTurnover: [...new Set([...itemCogs.keys(), ...stock.map((row) => row.item_id)])].map((itemId) => { const value = stock.filter((row) => row.item_id === itemId).reduce((sum, row) => sum + row.inventoryValue, 0); const itemCost = itemCogs.get(itemId) ?? 0; return { id: itemId, name: itemMap.get(itemId)?.name ?? "Historical product", sku: itemMap.get(itemId)?.sku ?? "—", cogs: round(itemCost), value: round(value), turnover: value ? itemCost / value : null }; }).filter((row) => row.cogs || row.value).sort((a, b) => b.cogs - a.cogs), production, supplierScores, unallocatedExpenses: round(unallocatedExpenses), companyScope };
}

export function reportsCsv(headers: string[], rows: (string | number | null)[][]) {
  const cell = (value: string | number | null) => {
    let text = value === null ? "" : String(value);
    if (typeof value === "string" && /^[=+\-@\t\r]/.test(text)) text = `'${text}`;
    return `"${text.replaceAll('"', '""')}"`;
  };
  return "\uFEFF" + [headers, ...rows].map((row) => row.map(cell).join(",")).join("\r\n");
}
