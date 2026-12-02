"use client";

import { Fragment, FormEvent, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { createClient } from "@/src/lib/supabase/client";
import Link from "next/link";
import { Brand } from "./brand";
import { isEmployeeRole, parseSavedCart, calculateCart } from "@/src/lib/storefront";
import { BarcodeLabels, BarcodeScanner } from "./barcode-tools";
import { findBarcodeItem, resolveRetailBarcode } from "@/src/lib/barcodes";
import { operationTasks, readAllRows, TaskModule, counterSaleEvidence, posStock } from "@/src/lib/operations";
import { TaskBadge } from "./operations-hub";
import { OperationsOverview, ConnectedOrderSupply, type PlanAction } from "./connected-operations";
import type { PlanSnapshot, PlanWork } from "@/src/lib/fulfillment-plan";
import { EmployeeManagement, EmployeePasswordChange } from "./employee-management";
import { ReportsWorkspace } from "./reports-workspace";
import { ProcurementSettings } from "./procurement-settings";
import { PurchaseOrderDocument } from "./purchase-order-document";
import { OrdersWorkspace, OrderJourneyDrawer, orderNextStep, type EmployeeOrder, type OrderAction } from "./orders-workspace";
import { ReceivingWorkspace } from "./receiving-workspace";
import { PosPayment } from "./pos-payment";
import dynamic from "next/dynamic";
import { ProductionOrderCard, type ProductionNote, type ProductionOrder } from "./production-order-card";
import { ProductionCapacityIndicator } from "./production-capacity";
import { productionCapacity } from "@/src/lib/production-capacity";
import { PurchaseOrderForm, type PurchaseSubmission } from "./purchase-order-form";
import type { ForecastOrder } from "@/src/lib/supply-forecast";
import { cartMatchesOrder } from "@/src/lib/checkout";
import { inventoryReasonCode } from "@/src/lib/inventory-reason";

const SupplyForecast = dynamic(() => import("./supply-forecast"));

type Row = Record<string, unknown>;
type Item = { id: string; sku: string; name: string; sale_price: number; standard_cost: number; item_type: string; barcode: string; supplier_id?: string; reorder_point?: number; component_family?: string | null; compatible_bike_id?: string | null; lead_time_days?: number; ordering_cost?: number; annual_holding_cost?: number };
type Location = { id: string; name: string; city: string; location_type: string; tax_rate: number; postal_code?: string };
type Customer = { id: string; name: string; email: string };
type Supplier = { id: string; name: string };
type EmployeeProfile = { id: string; display_name: string };
type ModuleKey = TaskModule | "barcodes" | "employees" | "system" | "supply-lab";

const modules: { id: ModuleKey; label: string; subtab?: boolean }[] = [
  { id: "overview", label: "Overview" }, { id: "pos", label: "Point of sale" },
  { id: "inventory", label: "Inventory" }, { id: "receiving", label: "Receiving", subtab: true }, { id: "orders", label: "Sales orders" }, { id: "returns", label: "Returns" },
  { id: "production", label: "Production" }, { id: "purchasing", label: "Purchasing" },
  { id: "mrp", label: "MRP" }, { id: "supply-lab", label: "Supply forecast" }, { id: "reports", label: "Reports" }, { id: "shipments", label: "Shipments" },
  { id: "barcodes", label: "Barcode labels" }, { id: "employees", label: "Team access" }, { id: "system", label: "System & tools" },
];

const money = (value: unknown) => new Intl.NumberFormat("en-US", { style: "currency", currency: "USD" }).format(Number(value ?? 0));
const label = (value: unknown) => String(value ?? "—").replaceAll("_", " ");
const defaultProductionTarget = () => { const value=new Date(Date.now()+24*60*60*1000);value.setMinutes(0,0,0);return new Date(value.getTime()-value.getTimezoneOffset()*60000).toISOString().slice(0,16); };

export default function OperationsWorkspace() {
  const supabase = useMemo(() => createClient(), []);
  const [session, setSession] = useState<{ user: { id: string; email?: string } } | null>(null);
  const [profile, setProfile] = useState<Row | null>(null);
  const [authReady, setAuthReady] = useState(false);
  const [profileLoading, setProfileLoading] = useState(false);
  const [profileOwner, setProfileOwner] = useState<string | null>(null);
  const isStaff = profileOwner === session?.user.id && isEmployeeRole(profile?.role);
  const [module, setModule] = useState<ModuleKey>("overview");
  useEffect(() => {
    const query = new URLSearchParams(window.location.search);
    if (query.has("pos_checkout")) setModule("pos");
    else if (query.get("workspace") === "supply-lab") setModule("supply-lab");
  }, []);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState("");
  const [workspaceLoadError,setWorkspaceLoadError]=useState("");
  const [items, setItems] = useState<Item[]>([]);
  const [locations, setLocations] = useState<Location[]>([]);
  const [customers, setCustomers] = useState<Customer[]>([]);
  const [employeeProfiles, setEmployeeProfiles] = useState<EmployeeProfile[]>([]);
  const [inventory, setInventory] = useState<Row[]>([]);
  const [inventoryMovements, setInventoryMovements] = useState<Row[]>([]);
  const [stockReadError, setStockReadError] = useState("Loading inventory availability.");
  const [movementReadError, setMovementReadError] = useState("");
  const [financialEntries, setFinancialEntries] = useState<Row[]>([]);
  const [financeReadError, setFinanceReadError] = useState("");
  const cartCurrent = useRef<Record<string,number>>({});

  const [orders, setOrders] = useState<Row[]>([]);
  const [mrp, setMrp] = useState<Row[]>([]);
  const [suppliers, setSuppliers] = useState<Row[]>([]);
  const [supplierChoices, setSupplierChoices] = useState<Supplier[]>([]);
  const [purchaseOrders, setPurchaseOrders] = useState<Row[]>([]);
  const [workOrders, setWorkOrders] = useState<Row[]>([]);
  const [productionNotes, setProductionNotes] = useState<ProductionNote[]>([]);
  const [returns, setReturns] = useState<Row[]>([]);
  const [shipments, setShipments] = useState<Row[]>([]);
  const [selectedLocation, setSelectedLocation] = useState("");
  const [selectedCustomer, setSelectedCustomer] = useState("");
  const [selectedSupplier, setSelectedSupplier] = useState("");
  const [selectedComponent, setSelectedComponent] = useState("");
  const [selectedWarehouse, setSelectedWarehouse] = useState("");
  const [purchaseQuantity, setPurchaseQuantity] = useState(10);
  const [purchaseDraftVersion, setPurchaseDraftVersion] = useState(0);
  const [selectedBike, setSelectedBike] = useState("");
  const [productionQuantity, setProductionQuantity] = useState(1);
  const [productionTarget, setProductionTarget] = useState(defaultProductionTarget);
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [cart, setCart] = useState<Record<string, number>>({});
  useEffect(()=>{cartCurrent.current=cart;},[cart]);
  const [posDraftOwner, setPosDraftOwner] = useState<string | null>(null);
  const [discountCode, setDiscountCode] = useState("");
  const [promoPercent, setPromoPercent] = useState(0);
  const [barcode, setBarcode] = useState("");
  const [adjustItem, setAdjustItem] = useState("");
  const [adjustLocation, setAdjustLocation] = useState("");
  const [adjustDelta, setAdjustDelta] = useState(-1);
  const [adjustReason, setAdjustReason] = useState("CYCLE_COUNT");
  const [transferItem, setTransferItem] = useState("");
  const [transferFrom, setTransferFrom] = useState("");
  const [transferTo, setTransferTo] = useState("");
  const [transferQuantity, setTransferQuantity] = useState(1);
  const [returnOrder, setReturnOrder] = useState("");
  const [returnItem, setReturnItem] = useState("");
  const [returnQuantity, setReturnQuantity] = useState(1);
  const [returnReason, setReturnReason] = useState("CUSTOMER_CHANGED_MIND");
  const [returnDisposition, setReturnDisposition] = useState("restock");
  const [shipmentOrder, setShipmentOrder] = useState("");
  const [shipmentNote, setShipmentNote] = useState("");
  const [search, setSearch] = useState("");
  const [focusRecord, setFocusRecord] = useState<string | null>(null);
  const [posBikeFilter, setPosBikeFilter] = useState("");
  const [lastReceipt, setLastReceipt] = useState<Row | null>(null);
  const [exchangeItem, setExchangeItem] = useState("");
  const [exchangeQuantity, setExchangeQuantity] = useState(1);
  const [operationsReady, setOperationsReady] = useState(false);
  const [dispatchReady,setDispatchReady]=useState(false);
  const mutationInProgress = useRef(false);
  const refreshVersion=useRef(0);
  const [documentOrderId,setDocumentOrderId]=useState<string|null>(null);
  const [activeOrderId,setActiveOrderId]=useState<string|null>(null);
  const [orderJourneyOpen,setOrderJourneyOpen]=useState(false);
  const [workHandoff,setWorkHandoff]=useState<{text:string;module:TaskModule;label:string}|null>(null);
  const [supplySnapshot, setSupplySnapshot] = useState<PlanSnapshot | null>(null);
  const supplyReady = !!supplySnapshot;
  const [supplyError, setSupplyError] = useState('');
  const [workspaceUpdatedAt, setWorkspaceUpdatedAt] = useState<string | null>(null);
  const [refreshing, setRefreshing] = useState(false);
  const [plannedOrderId, setPlannedOrderId] = useState<string | null>(null);

  useEffect(() => {
    if (!isStaff || !session?.user.id) { setPosDraftOwner(null); return; }
    let saved;
    try { saved = JSON.parse(localStorage.getItem(`wcw-pos-draft-${session.user.id}`) ?? "null"); } catch { /* A corrupt draft starts empty. */ }
    setCart(parseSavedCart(JSON.stringify(saved?.cart ?? {})));
    if (typeof saved?.locationId === "string") setSelectedLocation(saved.locationId);
    setSelectedCustomer(typeof saved?.customerId === "string" ? saved.customerId : "");
    setDiscountCode(typeof saved?.discountCode === "string" ? saved.discountCode : "");
    setPosDraftOwner(session.user.id);
  }, [isStaff, session?.user.id]);

  useEffect(() => {
    if (!isStaff || !session?.user.id || posDraftOwner !== session.user.id) return;
    try { localStorage.setItem(`wcw-pos-draft-${session.user.id}`, JSON.stringify({ cart, locationId: selectedLocation, customerId: selectedCustomer, discountCode })); } catch { /* Server checkout recovery remains available. */ }
  }, [isStaff, session?.user.id, posDraftOwner, cart, selectedLocation, selectedCustomer, discountCode]);

  const refresh = useCallback(async () => {
    const version=++refreshVersion.current;
    setRefreshing(true);
    try {
    const [itemResult, locationResult, customerResult, employeeResult, stockResult, movementResult, ledgerResult, orderResult, mrpResult, supplierResult, supplierChoicesResult, poResult, workResult, noteResult, returnResult, shipmentResult, discountResult, dispatchResult, readiness, snapshotResult] = await Promise.all([
      supabase.from("items").select("*").eq("active", true).order("name"),
      supabase.from("locations").select("id,name,city,location_type,tax_rate,postal_code").eq("active", true).order("name"),
      supabase.from("customers").select("id,name,email").order("name"),
      readAllRows((from,to) => supabase.from("profiles").select("id,display_name").order("display_name").range(from,to)),
      supabase.from("inventory_by_location").select("*").order("location_name"),
      readAllRows((from,to) => supabase.from("inventory_movements").select("id,item_id,location_id,quantity_delta,unit_cost,reason_code,reference_type,reference_id,actor_id,created_at").order("created_at", { ascending: false }).range(from,to)),
      readAllRows((from,to) => supabase.from("financial_entries").select("id,account,debit,credit,reference_type,reference_id,entry_date").order("entry_date", { ascending: false }).order("id").range(from,to)),
      readAllRows((from,to) => supabase.from("sales_orders").select("id,order_number,customer_id,checkout_channel,status,payment_status,subtotal,total,discount_amount,tax_amount,requested_at,fulfilled_at,is_demo_payment,estimated_available_at,pickup,location_id,shipments(id,status,tracking_code,estimated_at,updated_at,shipment_events(status,note,occurred_at)),sales_order_lines(item_id,quantity,unit_price,unit_cost,inventory_location_id,reserved_quantity,fulfilled_quantity,items(name,sku))").order("created_at", { ascending: false }).range(from,to)),
      supabase.from("mrp_four_weeks").select("*", { count: "exact" }).order("order_by_date"),
      supabase.from("supplier_scorecard").select("*", { count: "exact" }),
      supabase.from("suppliers").select("id,name").eq("active", true).order("name"),
      readAllRows((from,to) => supabase.from("purchase_orders").select("id,po_number,supplier_id,location_id,status,ordered_at,expected_at,received_at,amount,created_by,purchase_order_lines(id,item_id,quantity_ordered,quantity_received,unit_cost)").order("created_at", { ascending: false }).range(from,to)),
      readAllRows((from,to) => supabase.from("production_orders").select("id,work_number,item_id,location_id,quantity_started,quantity_good,quantity_scrapped,quantity_reworked,status,started_at,finished_at,scheduled_finish_at,quality_reason_code,quality_reason,rolled_up_cost,is_demo_history,created_at").order("created_at", { ascending: false }).range(from,to)),
      readAllRows((from,to) => supabase.from("production_order_notes").select("id,production_order_id,note,created_by,created_at").order("created_at", { ascending: false }).range(from,to)),
      readAllRows((from,to) => supabase.from("returns").select("id,order_id,item_id,location_id,quantity,reason_code,disposition,refund_amount,created_at,items(name),sales_orders(order_number)").order("created_at", { ascending: false }).range(from,to)),
      readAllRows((from,to) => supabase.from("shipments").select("id,order_id,status,tracking_code,estimated_at,updated_at,shipment_events(status,note,occurred_at),sales_orders(order_number)").order("updated_at", { ascending: false }).range(from,to)),
      supabase.from("discounts").select("percent_off").eq("code", "WRIGHTISCOOL").eq("active", true).maybeSingle(),
      readAllRows((from,to)=>supabase.from("purchase_order_dispatches").select("id,purchase_order_id,recorded_at").order("recorded_at").range(from,to)),
      supabase.from("exchange_records").select("id",{head:true}).limit(0),
      supabase.rpc("fulfillment_snapshot"),
    ]);
    if(version!==refreshVersion.current)return;
    if (snapshotResult.error || !snapshotResult.data) setSupplyError('The live supply check could not refresh. Use Refresh to retry.');
    else { setSupplySnapshot(snapshotResult.data as PlanSnapshot); setSupplyError(''); }
    setDispatchReady(!dispatchResult.error);
    const failed = [itemResult,locationResult,customerResult,employeeResult,stockResult,movementResult,ledgerResult,orderResult,mrpResult,supplierResult,supplierChoicesResult,poResult,workResult,noteResult,returnResult,shipmentResult].filter((result) => result.error);
    if (failed.length) setWorkspaceLoadError(`Some workspace data could not refresh: ${failed[0].error?.message}. Displayed balances may be out of date.`);
    else {setWorkspaceLoadError("");setWorkspaceUpdatedAt(new Date().toISOString());}
    if (itemResult.data) setItems(itemResult.data as Item[]);
    if (locationResult.data) {
      const rows = locationResult.data as Location[];
      setLocations(rows);
      setSelectedLocation((current) => current || rows.find((row) => row.location_type === "storefront")?.id || "");
      setSelectedWarehouse((current) => current || rows.find((row) => row.location_type === "warehouse")?.id || "");
      setAdjustLocation((current) => current || rows.find((row) => row.location_type === "warehouse")?.id || "");
      setTransferFrom((current) => current || rows.find((row) => row.location_type === "warehouse")?.id || "");
      setTransferTo((current) => current || rows.find((row) => row.location_type === "storefront")?.id || "");
    }
    if (itemResult.data?.length) {
      const rows = itemResult.data as Item[];
      setAdjustItem((current) => current || rows[0].id);
      setTransferItem((current) => current || rows[0].id);
      setSelectedComponent((current) => current || rows.find((row) => row.item_type === "component" && row.compatible_bike_id)?.id || rows.find((row) => row.item_type === "component")?.id || "");
      setSelectedBike((current) => current || rows.find((row) => row.item_type === "bike")?.id || "");
    }
    if (customerResult.data) setCustomers(customerResult.data as Customer[]);
    if (employeeResult.data) setEmployeeProfiles(employeeResult.data as EmployeeProfile[]);
    setStockReadError(stockResult.error ? "Inventory availability could not refresh. Refresh data before taking payment." : "");
    setMovementReadError(movementResult.error ? "Recorded inventory movements could not be loaded." : "");
    if (stockResult.data) setInventory(stockResult.data as Row[]);
    if (movementResult.data) setInventoryMovements(movementResult.data as Row[]);
    setFinanceReadError(ledgerResult.error?"Financial entries could not refresh.":"");
    if(ledgerResult.data)setFinancialEntries(ledgerResult.data as Row[]);
    if (orderResult.data) setOrders(counterSaleEvidence(orderResult.data as Row[], (movementResult.data??[]) as Row[], !movementResult.error));
    if (mrpResult.data) setMrp(mrpResult.data as Row[]);
    if (supplierResult.data) setSuppliers(supplierResult.data as Row[]);
    if (supplierChoicesResult.data) {
      const rows = supplierChoicesResult.data as Supplier[];
      setSupplierChoices(rows);
      const component = (itemResult.data as Item[] | null)?.find((item) => item.item_type === "component");
      setSelectedSupplier((current) => current || rows.find((supplier) => supplier.id === component?.supplier_id)?.id || rows[0]?.id || "");
    }
    if (poResult.data) {
      const sent=new Set((dispatchResult.data??[]).map(row=>String(row.purchase_order_id)));
      setPurchaseOrders((poResult.data as Row[]).map(po=>({...po,delivery_recorded:dispatchResult.error?undefined:sent.has(String(po.id))})));
    }
    if (workResult.data) setWorkOrders(workResult.data as Row[]);
    if (noteResult.data) setProductionNotes(noteResult.data as ProductionNote[]);
    if (returnResult.data) setReturns((returnResult.data as Row[]).map((row) => ({
      ...row,
      item_name: (row.items as { name?: string } | null)?.name ?? row.item_id,
      order_number: (row.sales_orders as { order_number?: number } | null)?.order_number ?? row.order_id,
    })));
    if (shipmentResult.data) setShipments((shipmentResult.data as Row[]).map((row) => ({
      ...row,
      order_number: (row.sales_orders as { order_number?: number } | null)?.order_number ?? row.order_id,
    })));
    if (discountResult.data) setPromoPercent(Number(discountResult.data.percent_off));
    setOperationsReady(!readiness.error);
    } catch (failure) { if(version===refreshVersion.current){setWorkspaceLoadError(failure instanceof Error?failure.message:"Workspace data could not refresh. Your saved transactions have not been undone.");setSupplyError('The live supply check could not refresh. Use Refresh to retry.');setStockReadError('Inventory availability could not refresh. Refresh data before taking payment.');setMovementReadError('Inventory movements could not refresh.');setFinanceReadError('Financial entries could not refresh.');} }
    finally {if(version===refreshVersion.current)setRefreshing(false);}
  }, [supabase]);

  useEffect(() => {
    supabase.auth.getSession().then(({ data }) => { setSession(data.session as typeof session); setAuthReady(true); });
    const { data: listener } = supabase.auth.onAuthStateChange((_event, nextSession) => { setSession(nextSession as typeof session); setAuthReady(true); });
    return () => listener.subscription.unsubscribe();
  }, [supabase]);

  useEffect(() => {
    let current = true;
    if (!session) { setProfile(null); setProfileOwner(null); setProfileLoading(false); return; }
    setProfileLoading(true);
    supabase.from("profiles").select("display_name,role").eq("id", session.user.id).single().then(({ data, error }) => {
      if (!current) return;
      setProfile(data); setProfileOwner(session.user.id); setProfileLoading(false);
      if (error) setNotice("Your employee access could not be loaded. Please sign in again.");
    });
    return () => { current = false; };
  }, [session, supabase]);

  useEffect(() => {
    if (!session || !isStaff) return;
    void refresh();
    let scheduled:ReturnType<typeof setTimeout>|undefined;
    const queueRefresh=()=>{clearTimeout(scheduled);scheduled=setTimeout(()=>{void refresh();},150);};
    let channel = supabase.channel("erp-live-updates")
      .on("postgres_changes", { event: "*", schema: "public", table: "inventory" }, queueRefresh)
      .on("postgres_changes", { event: "*", schema: "public", table: "inventory_movements" }, queueRefresh)
      .on("postgres_changes", { event: "*", schema: "public", table: "financial_entries" }, queueRefresh)
      .on("postgres_changes", { event: "*", schema: "public", table: "sales_orders" }, queueRefresh)
      .on("postgres_changes", { event: "*", schema: "public", table: "shipment_events" }, queueRefresh)
      .on("postgres_changes", { event: "*", schema: "public", table: "purchase_orders" }, queueRefresh)
      .on("postgres_changes", { event: "*", schema: "public", table: "production_orders" }, queueRefresh)
      .on("postgres_changes", { event: "*", schema: "public", table: "production_order_notes" }, queueRefresh)
      .on("postgres_changes", { event: "*", schema: "public", table: "items" }, queueRefresh)
      .on("postgres_changes", { event: "*", schema: "public", table: "returns" }, queueRefresh)
      .on("postgres_changes", { event: "*", schema: "public", table: "shipments" }, queueRefresh)
      .on("postgres_changes", { event: "*", schema: "public", table: "sales_order_lines" }, queueRefresh)
      .on("postgres_changes", { event: "*", schema: "public", table: "purchase_order_lines" }, queueRefresh)
      .on("postgres_changes", { event: "*", schema: "public", table: "bom_lines" }, queueRefresh)
;
    if (supplyReady) channel = channel.on("postgres_changes", { event: "*", schema: "public", table: "order_work_links" }, queueRefresh);
    if(dispatchReady)channel=channel.on("postgres_changes", { event: "*", schema: "public", table: "purchase_order_dispatches" }, queueRefresh);
    channel.subscribe();
    const refreshOnFocus = () => { void refresh(); };
    window.addEventListener("focus", refreshOnFocus);
    const fallbackRefresh = window.setInterval(() => { if (document.visibilityState === "visible") void refresh(); }, orderJourneyOpen?5000:15000);
    return () => { clearTimeout(scheduled); void supabase.removeChannel(channel); window.removeEventListener("focus", refreshOnFocus); window.clearInterval(fallbackRefresh); };
  }, [session, isStaff, supabase, refresh, orderJourneyOpen, dispatchReady, supplyReady]);

  async function authenticate(event: FormEvent) {
    event.preventDefault(); setBusy(true); setNotice("");
    const result = await supabase.auth.signInWithPassword({ email, password });
    setBusy(false); setPassword("");
    setNotice(result.error?.message ?? "Signed in. Checking employee access…");
  }

  async function runMutation(action: () => Promise<unknown>) {
    if (mutationInProgress.current) return false;
    mutationInProgress.current = true; setBusy(true);
    try { await action(); return true; }
    catch (error) { setNotice(error instanceof Error ? error.message : "The transaction could not finish. Refresh before trying again."); return false; }
    finally { mutationInProgress.current = false; setBusy(false); }
  }

  async function loadPaidPosReceipt(orderId: string) {
    const receipt = await supabase.from("sales_orders").select("id,order_number,checkout_channel,payment_status,status,subtotal,discount_amount,tax_amount,total,created_at,paid_at,fulfilled_at,location_id,sales_order_lines(item_id,quantity,unit_price,unit_cost,inventory_location_id,fulfilled_quantity,items(name,sku))")
      .eq("id", orderId).eq("payment_status", "paid").single();
    if (receipt.error || !receipt.data) throw new Error("Payment was verified, but the receipt could not load. Check order history before taking another payment.");
    setLastReceipt(receipt.data as Row);
    if (cartMatchesOrder(cart, receipt.data.sales_order_lines)) { setCart({}); setDiscountCode(""); }
    setNotice(`Stripe test payment verified. Sale ${receipt.data.order_number} recorded for ${money(receipt.data.total)}.`);
    await refresh();
  }

  async function scanBarcode(value: string) {
    setBarcode(value);
    const result = resolveRetailBarcode(items, retailItems.map(item=>item.id), value);
    let error = "";
    if (result.kind === "not-loaded") error = "Products have not loaded yet. Refresh data, then scan again.";
    else if (result.kind === "unknown") error = `Barcode ${result.barcode} is not in the loaded catalog. Check the printed value or refresh data if this is a new product.`;
    else if (result.kind === "ambiguous") error = `Barcode ${result.barcode} matches more than one product. Ask a manager to correct the labels.`;
    else if (result.kind === "inventory-only") error = `${result.item.name} (${result.item.sku}) has an inventory-only label. Choose the correct bike-specific product in POS and print its Retail / POS label. Nothing was added to the sale.`;
    if (error) { setNotice(error); throw new Error(error); }
    if (result.kind !== "sellable") return;
    const found = result.item;
    try { addPosItem(found); } catch(error) { setNotice(error instanceof Error?error.message:"Check stock before adding this item."); throw error; }
    setNotice(`${found.name} added to the sale.`); setBarcode("");
  }

  function addPosItem(item: Item) {
    if(stockReadError)throw new Error(stockReadError);
    const next=(cartCurrent.current[item.id]??0)+1, availability=posStock(item,selectedLocation,locations,inventory,next);
    if(!availability.ready)throw new Error(availability.reason);
    const updated={...cartCurrent.current,[item.id]:next};cartCurrent.current=updated;setCart(updated);
  }
  function clickPosItem(item: Item){try{addPosItem(item);}catch(error){setNotice(error instanceof Error?error.message:'Check stock before adding this item.');}}

  async function createPurchaseOrder(draft: PurchaseSubmission) {
    const {data,error}=await supabase.rpc(plannedOrderId ? "create_order_purchase" : "create_purchase_order",{...(plannedOrderId ? {p_order_id:plannedOrderId} : {}),p_supplier_id:draft.supplierId,p_location_id:draft.warehouseId,p_lines:draft.lines,p_request_id:draft.requestId});
    let orderId=data;
    if(error){
      const saved=await supabase.from("purchase_orders").select("id").eq("client_request_id",draft.requestId).eq("created_by",session?.user.id??"").maybeSingle();
      if(saved.data?.id)orderId=saved.data.id;
      else throw new Error(`${error.message} Your draft is preserved. Check purchase history before starting another order.`);
    }
    if(!orderId)throw new Error("Purchase creation could not be confirmed. Check history before retrying.");
    setNotice("Purchase order created. Review and send its document, then record the delivery under Receiving.");
    setPlannedOrderId(null);setDocumentOrderId(String(orderId));await refresh();
  }

  async function receivePurchaseDelivery(orderId:string,lines:{item_id:string;quantity:number;confirmed:true}[],requestId:string) {
    let {data,error}=await supabase.rpc("confirm_purchase_order_receipt",{p_order_id:orderId,p_lines:lines,p_request_id:requestId});
    if(error){
      const saved=await supabase.from("purchase_receipt_batches").select("result").eq("request_id",requestId).eq("posted_by",session?.user.id??"").maybeSingle();
      if(saved.data?.result){data=saved.data.result;error=null;}
      else throw new Error(`${error.message} Your entries are preserved. Check receipt activity before starting a different delivery.`);
    }
    setNotice(`${Number(data?.line_count??lines.length)} confirmed ${Number(data?.line_count??lines.length)===1?'item':'items'} added to inventory.`);
    setWorkHandoff({text:"Purchase receipt saved. Confirmed quantities are now in inventory and attributed to you.",module:"production",label:"Continue to production"});
    await refresh();
  }

  async function createProductionOrder() {
    if(!selectedBike||!selectedWarehouse) return setNotice("Choose a bike and warehouse.");
    const target=new Date(productionTarget);
    if(!productionTarget||Number.isNaN(target.getTime())||target.getTime()<=Date.now())throw new Error("Choose a future target finish time.");
    if(refreshing||supplyError||!productionCapacity(supplySnapshot,selectedBike,selectedWarehouse,productionQuantity).canRelease) throw new Error("Refresh warehouse stock and resolve the parts shortage before releasing this build.");
    const {error}=await supabase.rpc(plannedOrderId ? "create_order_production" : "create_production_order",{...(plannedOrderId ? {p_order_id:plannedOrderId} : {}),p_item_id:selectedBike,p_location_id:selectedWarehouse,p_quantity:Number(productionQuantity),p_scheduled_finish_at:target.toISOString()});
    setNotice(error?.message??"Production order released."); if(!error) { setPlannedOrderId(null); await refresh(); }
  }

  async function startProductionOrder(work:Row) {
    const {error}=await supabase.rpc("start_production_order",{p_work_order_id:work.id});
    if(error)throw new Error(error.message);
    setNotice(`WO-${work.work_number} started. Its elapsed-time clock is running.`);await refresh();
  }

  async function finishProductionOrder(work:Row,good:number,scrapped:number,reworked:number,reasonCode:string,reason:string) {
    const {data,error}=await supabase.rpc("complete_production_order",{p_work_order_id:work.id,p_good:good,p_scrapped:scrapped,p_reworked:reworked,p_quality_reason_code:reasonCode||null,p_quality_reason:reason||null});
    if(error)throw new Error(error.message);
    const perGood=good>0?` · ${money(Number(data)/good)} per good bike`:"";
    setNotice(`Production completed. Total rolled-up component cost: ${money(data)}${perGood}.`); {setWorkHandoff({text:"Build completed. Finished bikes are in warehouse inventory. Transfer them to the storefront before fulfilling storefront bike orders.",module:"inventory",label:"Open inventory transfers"}); await refresh();}
  }

  async function addProductionNote(work:Row,note:string) {
    const {error}=await supabase.rpc("add_production_order_note",{p_work_order_id:work.id,p_note:note});
    if(error)throw new Error(error.message);
    setNotice(`Note added to WO-${work.work_number} for all employees.`);await refresh();
  }

  async function adjustStock() {
    const { data, error } = await supabase.rpc("adjust_inventory", { p_item_id: adjustItem, p_location_id: adjustLocation, p_delta: Number(adjustDelta), p_reason: adjustReason });
    setNotice(error?.message ?? `Inventory adjusted. New on-hand: ${data}.`); if (!error) await refresh();
  }

  async function manuallyAdjustStock(itemId:string,locationId:string,delta:number) {
    const {data,error}=await supabase.rpc("confirm_manual_inventory_adjustment",{p_item_id:itemId,p_location_id:locationId,p_delta:delta,p_confirmed:true});
    if(error)throw new Error(error.message);
    setNotice(`Manual inventory adjustment confirmed. New on-hand: ${data}.`);await refresh();
  }

  async function transferStock() {
    const { error } = await supabase.rpc("transfer_inventory", { p_item_id: transferItem, p_from: transferFrom, p_to: transferTo, p_quantity: Number(transferQuantity) });
    setNotice(error?.message ?? "Transfer posted. Both locations updated."); if (!error) await refresh();
  }

  async function processReturn() {
    const { data, error } = await supabase.rpc("process_return", { p_order_id: returnOrder, p_item_id: returnItem, p_location_id: selectedLocation, p_quantity: Number(returnQuantity), p_reason_code: returnReason, p_disposition: returnDisposition });
    setNotice(error?.message ?? `Return recorded. Calculated refund: ${money(data.refund_amount)}. Settle the refund separately with the payment provider.`); if (!error) await refresh();
  }

  async function createShipment() {
    const { data, error } = await supabase.rpc("create_demo_shipment", { p_order_id: shipmentOrder });
    const order = orders.find((row) => row.id === shipmentOrder);
    setNotice(error?.message ?? `Tracking shipment for order ${String(order?.order_number ?? data).slice(0, 12)} created.`); if (!error) await refresh();
  }

  async function updateShipment(shipmentId: string, status: string) {
    const orderId=shipments.find(shipment=>shipment.id===shipmentId)?.order_id;
    if(["packed","in_transit"].includes(status)&&orders.find(order=>order.id===orderId)?.status!=="fulfilled")throw new Error("Open the order journey and fulfill its items before packing or transfer.");
    const { error } = await supabase.rpc("update_demo_shipment", { p_shipment_id: shipmentId, p_status: status, p_note: shipmentNote.trim() || `Shipment status updated to ${status.replaceAll("_", " ")}` });
    setNotice(error?.message ?? "Shipment timeline updated and synced live."); if (!error) { setShipmentNote(""); await refresh(); }
  }

  function goTo(module: TaskModule, recordId?: string) { const sale=module==="inventory"?orders.find(order=>order.id===recordId):null;if(sale){setPlannedOrderId(null);setModule("inventory");setFocusRecord(null);setSearch(String(sale.order_number));return;} setPlannedOrderId(null); setModule(module); setFocusRecord(recordId ?? null); setSearch(""); if(module==="orders"&&recordId&&orders.some(order=>order.id===recordId))setActiveOrderId(recordId); if(module==="inventory"&&recordId&&items.some((item)=>item.id===recordId)){setAdjustItem(recordId);setTransferItem(recordId);} }

  function reviewSupplyAction(action: PlanAction) {
    goTo(action.module);
    setOrderJourneyOpen(false);
    setPlannedOrderId(action.module === 'inventory' ? null : action.orderId ?? null);
    setActiveOrderId(action.orderId ?? null);
    setSelectedWarehouse(action.locationId);
    if (action.module === 'purchasing') {
      setSelectedComponent(action.itemId); setPurchaseQuantity(action.quantity); setPurchaseDraftVersion(current=>current+1);
      const supplierId = items.find(item => item.id === action.itemId)?.supplier_id;
      setSelectedSupplier(supplierId ?? '');
    } else if (action.module === 'production') {
      const target = orders.find(order => order.id === action.orderId);
      const bike = action.itemId || ((target?.sales_order_lines as Row[] | undefined)?.find(line => items.some(item => item.id === line.item_id && item.item_type === 'bike'))?.item_id as string | undefined);
      if (bike) setSelectedBike(bike);
      setProductionQuantity(action.quantity);
    } else {
      const target = orders.find(order => order.id === action.orderId);
      const bike = action.itemId || ((target?.sales_order_lines as Row[] | undefined)?.find(line => items.some(item => item.id === line.item_id && item.item_type === 'bike'))?.item_id as string | undefined);
      if (bike) setTransferItem(bike);
      setTransferFrom(action.locationId);
      const warehouse = locations.find(location => location.id === action.locationId);
      const pickup = locations.find(location => location.id === action.destinationId) ?? locations.find(location => location.location_type === 'storefront' && location.city === warehouse?.city);
      if (pickup) setTransferTo(pickup.id);
      setTransferQuantity(action.quantity);
    }
    setNotice('The supply check filled in a draft. Review these values; stock can change. Nothing is posted until you use this workspace’s action button.');
  }

  function purchaseFromPlan(row: Row) {
    setPlannedOrderId(null);setPurchaseDraftVersion(current=>current+1);
    setSelectedComponent(String(row.component_item_id)); setSelectedWarehouse(String(row.location_id)); setPurchaseQuantity(Number(row.suggested_order_quantity));
    const item=items.find((item)=>item.id===row.component_item_id); if(item?.supplier_id)setSelectedSupplier(item.supplier_id);
    setModule("purchasing");setFocusRecord(null);setSearch("");setNotice("The material plan filled in this purchase order. Review the supplier, location, quantity and cost before creating it.");
  }

  async function ensureOrderShipment(orderId:string) {
    const find=()=>supabase.from("shipments").select("id").eq("order_id",orderId).maybeSingle();
    const existing=await find();
    if(existing.error)throw new Error(existing.error.message);
    if(existing.data)return String(existing.data.id);
    const created=await supabase.rpc("create_demo_shipment",{p_order_id:orderId});
    if(!created.error&&created.data)return String(created.data);
    const retry=await find();
    if(retry.data)return String(retry.data.id);
    throw new Error(created.error?.message??"Tracking could not be created. Your order history remains available.");
  }
  function openOrderJourney(orderId:string){setNotice("");setActiveOrderId(orderId);setOrderJourneyOpen(true);}
  async function advanceOrder(orderId:string,action:OrderAction){
    setNotice("");setActiveOrderId(orderId);setOrderJourneyOpen(true);
    try {
    if(action==="fulfill"){
      const result=await supabase.rpc("fulfill_sales_order",{p_order_id:orderId});
      if(result.error)throw new Error(result.error.message);
      try{await ensureOrderShipment(orderId);setNotice("Items fulfilled. This order stays here; the next step is Mark packed.");}
      catch(failure){setNotice(`Items were fulfilled. Tracking setup needs attention: ${failure instanceof Error?failure.message:"retry from Tracking & handoff"}`);}
    }else if(action==="packed"||action==="in_transit"){
      if(orders.find(order=>order.id===orderId)?.status!=="fulfilled")throw new Error("Fulfill the order before recording packing or transfer.");
      const shipmentId=await ensureOrderShipment(orderId);
      const result=await supabase.rpc("update_demo_shipment",{p_shipment_id:shipmentId,p_status:action,p_note:action==="packed"?"Order packed for customer pickup":"Transfer to the pickup store recorded by the team"});
      if(result.error)throw new Error(result.error.message);
      setNotice(action==="packed"?"Packing saved. Next: record transfer or mark ready for pickup.":"Transfer recorded. Next: mark ready when it reaches the pickup store.");
    }else{
      const result=await supabase.rpc("advance_order_fulfillment",{p_order_id:orderId,p_action:action});
      if(result.error)throw new Error(result.error.message);
      setNotice(action==="ready_for_pickup"?"Customer pickup readiness saved. Next: record collection.":"Collection saved. The completed order and its journey remain in your history.");
    }
    } finally { await refresh(); }
  }

  async function sendOrderReceipt(orderId:string){
    setNotice("");
    const {data,error}=await supabase.functions.invoke("send-order-receipt",{body:{order_id:orderId}});
    if(error){
      let message="The receipt could not be sent. Check email delivery configuration and try again.";
      if(error.context instanceof Response){try{const failure=await error.context.json();message=failure.error??failure.message??message;}catch{/* Use the safe fallback. */}}
      throw new Error(message);
    }
    if(!data?.sent)throw new Error(data?.error??"The receipt could not be sent.");
    setNotice(data.message??"Receipt emailed to the customer.");
  }

  async function exchangeSale() {
    if (!returnOrder || !returnItem || !exchangeItem) return setNotice("Select the original order, returned item, and replacement product.");
    setBusy(true);
    const {data,error} = await supabase.rpc("exchange_sales_order", {p_order_id:returnOrder,p_item_id:returnItem,p_location_id:selectedLocation,p_quantity:returnQuantity,p_reason_code:returnReason,p_replacement_item_id:exchangeItem,p_replacement_quantity:exchangeQuantity,p_disposition:"restock"});
    setBusy(false);setNotice(error?.message ?? `Exchange recorded. Return credit ${money(data?.refund_amount)}, replacement ${money(data?.replacement_total)}, balance ${money(data?.balance_due)}.`);
    if(!error) await refresh();
  }

  function selectInventoryBarcode(value: string) {
    const item=findBarcodeItem(items,value);
    if(!item) throw new Error("No inventory item matches this barcode.");
    setAdjustItem(item.id);setNotice(`${item.name} selected for inventory adjustment.`);
  }

  if (!authReady || (session && (profileLoading || !profile || profileOwner !== session.user.id))) return <main className="auth-page"><section className="auth-card"><Brand/><h1>Employee workspace</h1><p role="status">Checking your account and employee access…</p>{notice && <p className="notice">{notice}</p>}{notice && <button className="secondary" onClick={() => void supabase.auth.signOut()}>Sign in again</button>}<Link href="/" className="link-button">Back to the shop</Link></section></main>;

  if (!session) return <main className="auth-page employee-auth"><div className="employee-auth-story"><Link href="/" className="brand-link"><Brand/></Link><div><p className="eyebrow">BEHIND EVERY GREAT RIDE</p><h1>A connected team.<br/>A smoother operation.</h1><p>Sales, inventory, purchasing, and production. One workspace for the Wasatch team.</p></div><Link href="/" className="employee-back-link">← Back to the customer shop</Link></div><form className="auth-card" onSubmit={authenticate}><p className="eyebrow">EMPLOYEE ACCESS</p><h2>Welcome to the workspace.</h2><p className="muted">Sign in with your employee account.</p><label>Email<input type="email" required value={email} onChange={(event) => setEmail(event.target.value)} autoComplete="email"/></label><label>Password<input type="password" required value={password} onChange={(event) => setPassword(event.target.value)} autoComplete="current-password"/></label><button className="primary" disabled={busy}>{busy ? "Signing in…" : "Sign in to workspace"}</button>{notice && <p className="notice" role="status">{notice}</p>}<a className="link-button" href={`${process.env.NEXT_PUBLIC_BASE_PATH || ""}/reset-password/`}>Forgot password?</a><p className="footnote">Shopping with us? <Link href="/">Visit the customer store</Link>.</p></form></main>;

  if (!isStaff) return <main className="auth-page"><section className="auth-card"><Brand/><h1>Employee access required</h1><p className="muted">This account is a customer account. You can shop bikes and follow your orders in the customer store.</p><Link className="primary" href="/">Go to the shop</Link><button className="secondary" onClick={() => void supabase.auth.signOut()}>Sign in with an employee account</button></section></main>;

  const store = locations.find((location) => location.id === selectedLocation);
  const posTotals = calculateCart(items,cart,discountCode.trim().toUpperCase()==="WRIGHTISCOOL"?promoPercent:0,store?.tax_rate??0);
  const cartRows = posTotals.rows;
  const subtotal = posTotals.subtotal, discountPreview = posTotals.discount;
  const buildCapacity = productionCapacity(supplyError ? null : supplySnapshot,selectedBike,selectedWarehouse,productionQuantity);
  const buildRequirements = buildCapacity.materials;
  const tasks = operationTasks({items, locations, inventory, orders, purchaseOrders, workOrders, mrp, shipments});
  const fulfilledOrders = orders.filter((row) => ["fulfilled", "closed"].includes(String(row.status)));
  const fulfillmentOrders = orders.filter(row=>row.checkout_channel!=="pos"&&!row.pos_issue_recorded);
  const activeOrders = fulfillmentOrders.filter((row) => !["closed", "cancelled"].includes(String(row.status)));
  const selectedReturnOrder = orders.find((row) => row.id === returnOrder);
  const returnLines = (selectedReturnOrder?.sales_order_lines as Row[] | undefined) ?? [];
  const unshippedOrders = activeOrders.filter((row) => !row.shipments || (Array.isArray(row.shipments) && row.shipments.length === 0));
  const itemName = (id: unknown) => items.find((item) => item.id === id)?.name ?? String(id ?? "—");
  const locationName = (id: unknown) => locations.find((location) => location.id === id)?.name ?? String(id ?? "—");
  const visibleModules = modules.filter((entry)=>entry.id!=="employees"||profile?.role==="manager");
  const inventoryOrder = orders.find(order=>String(order.order_number)===search.trim().replace(/^O\s*#?\s*/i,""));
  const inventoryOrderItems = new Set([...(Array.isArray(inventoryOrder?.sales_order_lines)?inventoryOrder.sales_order_lines as Row[]:[]).map(line=>line.item_id),...inventoryMovements.filter(movement=>movement.reference_type==="sales_order"&&movement.reference_id===inventoryOrder?.id).map(movement=>movement.item_id)]);
  const matches = (row: Row) => (!focusRecord || [row.id,row.order_id,row.purchase_order_id,row.item_id,row.component_item_id].includes(focusRecord)) && (!search || JSON.stringify(row).toLowerCase().includes(search.toLowerCase()));
  const variantFamilies = new Set(items.filter((item)=>item.compatible_bike_id).map((item)=>item.component_family));
  const activeOrder=(orders.find(order=>order.id===activeOrderId) as unknown as EmployeeOrder|undefined)??null;
  const retailItems = items.filter((item)=>Number(item.sale_price)>0 && (item.item_type!=="component" || item.compatible_bike_id || !variantFamilies.has(item.sku.split("-")[1])));
  const posProblems=cartRows.map(item=>posStock(item,selectedLocation,locations,inventory,cart[item.id])).filter(stock=>!stock.ready);
  const posBlocked=stockReadError||(refreshing?"Checking current inventory.":posProblems[0]?.reason??"");
  const posItems = retailItems.filter((item)=>(!posBikeFilter||item.id===posBikeFilter||item.compatible_bike_id===posBikeFilter)&&(!search||`${item.name} ${item.sku} ${item.barcode}`.toLowerCase().includes(search.toLowerCase())));


  return (
    <main className="erp-shell">
      <aside className="sidebar">
        <Link href="/" className="sidebar-brand" aria-label="Back to Wasatch Cycle Works store"><Brand compact/></Link><span className="workspace-label">OPERATIONS WORKSPACE</span>
        {isStaff ? <nav aria-label="ERP modules">{visibleModules.map((entry) => <div className={`nav-entry${entry.subtab?" nav-subentry":""}${module===entry.id?" active":""}`} key={entry.id}><button className={module===entry.id?"nav-item selected":"nav-item"} onClick={() => {setPlannedOrderId(null);setModule(entry.id);setFocusRecord(null);setSearch("");}}>{entry.label}</button><TaskBadge module={entry.id} label={entry.label} tasks={tasks} onNavigate={goTo}/></div>)}</nav> : <div className="customer-nav">Customer pickup store</div>}
        <div className="side-user"><span className="avatar">{(profile?.display_name as string)?.slice(0,1)?.toUpperCase() || "U"}</span><div><strong>{profile?.display_name as string || session.user.email}</strong><span>{label(profile?.role)}</span></div></div>
        <Link href="/" className="sidebar-shop-link">← Customer storefront</Link><button className="link-button" onClick={() => supabase.auth.signOut()}>Sign out</button>
      </aside>
      <section className="main-area">
        <header className="topbar"><div><p className="eyebrow">{isStaff ? modules.find((entry) => entry.id === module)?.label : "Customer store"}</p><h1>{isStaff ? (module === "overview" ? "Good day, team" : modules.find((entry) => entry.id === module)?.label) : "Shop bikes for pickup"}</h1></div><div className="live-pill"><i /> {supplyError ? 'Check connection' : refreshing ? 'Checking data…' : workspaceUpdatedAt ? `Updated ${new Date(workspaceUpdatedAt).toLocaleTimeString()}` : 'Loading data…'}</div></header>
        {workspaceLoadError&&<p className="notice" role="alert">{workspaceLoadError}</p>}{notice && <div className="notice banner" role="status">{notice}<button onClick={() => setNotice("")}>Dismiss</button></div>}
        {activeOrder&&<section className="order-context" aria-label="Current order handoff"><div><strong>Following order {activeOrder.order_number}</strong><p>{orderNextStep(activeOrder).label}</p></div><div className="inline-actions"><button className="secondary" onClick={()=>setOrderJourneyOpen(true)}>Open order journey</button><button className="secondary" onClick={()=>goTo("shipments",activeOrder.id)}>Tracking & handoff →</button><button className="link-button" onClick={()=>{setActiveOrderId(null);setPlannedOrderId(null);setOrderJourneyOpen(false);}}>Clear order context</button></div></section>}
        {workHandoff&&<section className="order-context" aria-label="Next operational step"><p>{workHandoff.text}</p><div className="inline-actions"><button className="secondary" onClick={()=>goTo(workHandoff.module)}>{workHandoff.label} →</button><button className="secondary" onClick={()=>goTo("orders")}>Review customer orders →</button><button className="link-button" onClick={()=>setWorkHandoff(null)}>Dismiss</button></div></section>}
        {plannedOrderId && <section className="order-context" aria-label="Linked work draft"><p>This new {module === 'purchasing' ? 'purchase' : 'build'} will be linked to order {String(orders.find(order => order.id === plannedOrderId)?.order_number ?? '')}.</p><button className="link-button" onClick={() => setPlannedOrderId(null)}>Make this general work instead</button></section>}
        <>
          {focusRecord && <div className="focused-record"><span>Showing the selected task record</span><button className="link-button" onClick={()=>setFocusRecord(null)}>Show all records</button></div>}
          {!["overview","reports","barcodes","employees","system","supply-lab"].includes(module) && <div className="workspace-tools"><input aria-label="Search current workspace" value={search} onChange={(e)=>setSearch(e.target.value)} placeholder={module==="orders"?"Search by order number, SKU, or location":module==="inventory"?"Search item, SKU, barcode, or order number":"Search items, orders, locations, or barcodes"}/><button className="secondary" onClick={()=>void refresh()}>Refresh data</button></div>}
          {module === "overview" && <OperationsOverview orders={fulfillmentOrders as unknown as EmployeeOrder[]} workOrders={workOrders as unknown as PlanWork[]} tasks={tasks} snapshot={supplySnapshot} error={supplyError} onNavigate={goTo} onOpenOrder={openOrderJourney} onPlanAction={reviewSupplyAction} onRefresh={() => void refresh()} updatedAt={workspaceUpdatedAt} refreshing={refreshing}/>}
          {module === "pos" && <div className="split-grid"><section className="panel"><div className="panel-heading"><div><h2>New sale</h2><p>In-stock counter sales only. Finish any build, receipt or storefront transfer before taking payment.</p></div></div><label>Storefront<select value={selectedLocation} onChange={(e) => setSelectedLocation(e.target.value)}>{locations.filter((row) => row.location_type === "storefront").map((row) => <option key={row.id} value={row.id}>{row.name} · {(row.tax_rate*100).toFixed(2)}% tax</option>)}</select></label><label>Scan barcode<input value={barcode} onChange={(e) => setBarcode(e.target.value)} onKeyDown={(e) => { if(e.key==="Enter"){e.preventDefault();void scanBarcode(barcode).catch(()=>{});} }} placeholder="Scan or enter barcode, then press Enter" /></label><div className="workspace-tools"><BarcodeScanner onScan={scanBarcode} title="Scan to add to sale" buttonLabel="Scan with camera"/><select aria-label="Filter products by bike" value={posBikeFilter} onChange={(e)=>setPosBikeFilter(e.target.value)}><option value="">All bike types</option>{items.filter((item)=>item.item_type==="bike").map((item)=><option key={item.id} value={item.id}>{item.name}</option>)}</select></div><div className="product-grid">{posItems.map((item) => <button className="product-card" key={item.id} disabled={!!stockReadError||!posStock(item,selectedLocation,locations,inventory,(cart[item.id]??0)+1).ready} onClick={() => clickPosItem(item)}><span>{item.name}</span><strong>{money(item.sale_price)}</strong><small>{item.sku}</small><small className="pos-product-stock">{stockReadError?"Stock not confirmed":`${posStock(item,selectedLocation,locations,inventory).available??"Unknown"} ready · ${posStock(item,selectedLocation,locations,inventory).sourceName??"Location not confirmed"}`}</small>{!stockReadError&&posStock(item,selectedLocation,locations,inventory).available===0&&<small className="pos-stock-unready">{item.item_type==="bike"?posStock(item,selectedLocation,locations,inventory).transfer>0?"Transfer from warehouse first":"Build or restock before POS":"Receive stock before POS"}</small>}</button>)}</div></section><section className="panel pos-cart-panel"><h2>Current cart</h2>{cartRows.length ? cartRows.map((item)=><div className="cart-row" key={item.id}><span>{item.name}<small>{money(item.sale_price)} each</small></span><div><button aria-label={`Remove one ${item.name}`} onClick={()=>setCart((c)=>({...c,[item.id]:Math.max(0,(c[item.id]??0)-1)}))}>−</button><b>{cart[item.id]}</b><button aria-label={`Add one ${item.name}`} disabled={!!stockReadError||!posStock(item,selectedLocation,locations,inventory,(cart[item.id]??0)+1).ready} onClick={()=>clickPosItem(item)}>+</button></div></div>):<p className="muted">Add a bike to begin.</p>}<label>Customer<select value={selectedCustomer} onChange={(e)=>setSelectedCustomer(e.target.value)}><option value="">Guest sale</option>{customers.map((customer)=><option key={customer.id} value={customer.id}>{customer.name} · {customer.email}</option>)}</select></label><label>Discount code<input value={discountCode} onChange={(e)=>setDiscountCode(e.target.value.toUpperCase())} placeholder="WRIGHTISCOOL" /></label><div className="totals"><span>Subtotal</span><strong>{money(subtotal)}</strong><span>Discount</span><strong>−{money(discountPreview)}</strong><span>Tax · {((store?.tax_rate??0)*100).toFixed(2)}%</span><strong>{money(posTotals.tax)}</strong><span>Total</span><strong>{money(posTotals.total)}</strong></div><PosPayment supabase={supabase} employeeId={session.user.id} locationId={selectedLocation} customerId={selectedCustomer} lines={Object.entries(cart).filter(([,quantity])=>quantity>0).map(([item_id,quantity])=>({item_id,quantity}))} discountCode={discountCode} blockedReason={posBlocked} onPaid={loadPaidPosReceipt}/><p className="footnote">The {promoPercent}% code is first order only and is validated by the database at checkout.</p>{lastReceipt && <section className="pos-receipt"><h3>Receipt · Order {String(lastReceipt.order_number)}</h3><p>{String(lastReceipt.paid_at??lastReceipt.fulfilled_at??lastReceipt.created_at)}</p>{((lastReceipt.sales_order_lines as Row[])??[]).map((line,index)=><p key={index}>{String((line.items as Row)?.name)} · {String(line.quantity)} × {money(line.unit_price)}</p>)}<div className="totals"><span>Subtotal</span><b>{money(lastReceipt.subtotal)}</b><span>Discount</span><b>−{money(lastReceipt.discount_amount)}</b><span>Tax</span><b>{money(lastReceipt.tax_amount)}</b><span>Paid</span><b>{money(lastReceipt.total)}</b></div><button className="link-button" onClick={()=>{goTo("inventory");setSearch(String(lastReceipt.order_number));}}>View this sale in Inventory →</button></section>}</section></div>}
          {module === "inventory" && <>
            <section className="panel"><div className="panel-heading"><div><h2>Inventory by item</h2><p>Select an item to view its location balances, make a confirmed manual adjustment, and review complete inventory activity.</p></div><button className="secondary" onClick={refresh}>Refresh</button></div><InventoryByItem rows={inventory.filter(row=>inventoryOrder?inventoryOrderItems.has(row.item_id):matches(row))} movements={inventoryMovements} financialEntries={financialEntries} financeError={financeReadError} movementError={movementReadError} focusedOrderId={inventoryOrder?.id?String(inventoryOrder.id):null} locations={locations} employees={employeeProfiles} orders={orders} purchaseOrders={purchaseOrders} returns={returns} busy={busy} onManualAdjust={(itemId,locationId,delta)=>runMutation(()=>manuallyAdjustStock(itemId,locationId,delta))}/></section>
            <div className="split-grid">
              <section className="panel"><h2>Cycle count or damage adjustment</h2><p className="muted">Scan an item, confirm its location, and post a reason-coded adjustment.</p><BarcodeScanner title="Scan inventory item" onScan={selectInventoryBarcode}/><label>Item<select value={adjustItem} onChange={(e)=>setAdjustItem(e.target.value)}>{items.map((item)=><option key={item.id} value={item.id}>{item.name} · {item.sku}</option>)}</select></label><label>Location<select value={adjustLocation} onChange={(e)=>setAdjustLocation(e.target.value)}>{locations.map((location)=><option key={location.id} value={location.id}>{location.name}</option>)}</select></label><label>Quantity change<input type="number" value={adjustDelta} onChange={(e)=>setAdjustDelta(Number(e.target.value))} /></label><label>Reason<select value={adjustReason} onChange={(e)=>setAdjustReason(e.target.value)}><option value="CYCLE_COUNT">Cycle count</option><option value="DAMAGE">Damage</option><option value="SHRINK">Shrink</option><option value="CORRECTION">Correction</option></select></label><p className="footnote">Enter a change: -2 for damaged units, +2 for found stock. Damage and shrinkage must reduce stock.</p><button className="primary" disabled={busy||!Number.isSafeInteger(adjustDelta)||adjustDelta===0||(["DAMAGE","SHRINK"].includes(adjustReason)&&adjustDelta>0)} onClick={()=>void runMutation(adjustStock)}>Post adjustment</button></section>
              <section className="panel"><h2>Location transfer</h2><p className="muted">Move stock while preserving its weighted average cost.</p><label>Item<select value={transferItem} onChange={(e)=>setTransferItem(e.target.value)}>{items.map((item)=><option key={item.id} value={item.id}>{item.name} · {item.sku}</option>)}</select></label><label>From<select value={transferFrom} onChange={(e)=>setTransferFrom(e.target.value)}>{locations.map((location)=><option key={location.id} value={location.id}>{location.name}</option>)}</select></label><label>To<select value={transferTo} onChange={(e)=>setTransferTo(e.target.value)}>{locations.map((location)=><option key={location.id} value={location.id}>{location.name}</option>)}</select></label><label>Quantity<input type="number" min="1" value={transferQuantity} onChange={(e)=>setTransferQuantity(Number(e.target.value))} /></label><button className="primary" onClick={()=>void runMutation(transferStock)}>Post transfer</button></section>
            </div>
          </>}
          {module === "receiving" && <ReceivingWorkspace employeeId={session.user.id} orders={purchaseOrders.filter(matches)} items={items} locations={locations} suppliers={supplierChoices} employees={employeeProfiles} busy={busy} onReceive={(orderId,lines,requestId)=>runMutation(()=>receivePurchaseDelivery(orderId,lines,requestId))} onView={setDocumentOrderId}/>}
          {module === "orders" && <OrdersWorkspace focusedOrderId={activeOrderId} orders={orders.filter(row=>!focusRecord||[row.id,row.order_id].includes(focusRecord)) as unknown as EmployeeOrder[]} locations={locations} items={items} customers={customers} search={search} busy={busy} onOpen={openOrderJourney} onAdvance={(id,action)=>runMutation(()=>advanceOrder(id,action))} onSendReceipt={(id)=>runMutation(()=>sendOrderReceipt(id))}/>}
          {module === "returns" && <>
            <div className="split-grid"><section className="panel"><h2>Process return or exchange</h2><p className="muted">Select a fulfilled sale, returned item, disposition, and reason code. This records the ERP return; card refunds and exchange balances are settled separately with the payment provider.</p><label>Original order<select value={returnOrder} onChange={(e)=>{setReturnOrder(e.target.value);setReturnItem("");}}><option value="">Select an order</option>{fulfilledOrders.map((order)=><option key={String(order.id)} value={String(order.id)}>Order {String(order.order_number)} · {money(order.total)}</option>)}</select></label><label>Item<select value={returnItem} onChange={(e)=>setReturnItem(e.target.value)}><option value="">Select an item</option>{returnLines.map((line)=><option key={String(line.item_id)} value={String(line.item_id)}>{String((line.items as {name?:string}|null)?.name??itemName(line.item_id))} · sold {String(line.fulfilled_quantity??line.quantity)}</option>)}</select></label><label>Quantity<input type="number" min="1" value={returnQuantity} onChange={(e)=>setReturnQuantity(Number(e.target.value))} /></label><label>Reason code<input value={returnReason} onChange={(e)=>setReturnReason(e.target.value.toUpperCase().replaceAll(" ","_"))} /></label><label>Disposition<select value={returnDisposition} onChange={(e)=>setReturnDisposition(e.target.value)}><option value="restock">Restock</option><option value="quarantine">Quarantine</option><option value="scrap">Scrap</option><option value="exchange" disabled={!operationsReady}>Exchange</option></select></label><button className="primary" disabled={busy||!returnOrder||!returnItem||returnDisposition==="exchange"} onClick={()=>void runMutation(processReturn)}>Record return</button>{returnDisposition==="exchange" && <><label>Replacement product<select value={exchangeItem} onChange={(e)=>setExchangeItem(e.target.value)}><option value="">Select a replacement</option>{retailItems.map((item)=><option key={item.id} value={item.id}>{item.name} · {money(item.sale_price)}</option>)}</select></label><label>Replacement quantity<input type="number" min="1" value={exchangeQuantity} onChange={(e)=>setExchangeQuantity(Number(e.target.value))}/></label><button className="primary" disabled={busy||!returnOrder||!returnItem||!exchangeItem} onClick={()=>void runMutation(exchangeSale)}>Complete exchange</button></>}</section><section className="panel"><h2>Recent returns</h2><Rows rows={returns} columns={[["order_number","Order"],["item_name","Item"],["quantity","Qty"],["reason_code","Reason"],["disposition","Disposition"],["refund_amount","Refund"]]} moneyColumns={["refund_amount"]} /></section></div>
          </>}
          {module === "mrp" && <section className="panel"><h2>Four-week material requirements</h2><p className="muted">Paid demand is netted against reservations, finished bikes and active builds before exploding the BOM. Weekly component balances include scheduled PO receipts; suggested quantities are planned purchases, not stock already received.</p><Rows rows={mrp.filter(matches)} columns={[["requirement_date","Week of"],["location_name","Warehouse"],["parent_item","Source"],["component_item","Part"],["gross_requirement","Gross need"],["on_hand","Projected opening"],["open_purchase_quantity","Scheduled PO"],["suggested_order_quantity","Net to buy"],["projected_available","Projected closing"],["overdue_purchase_quantity","Overdue PO units"],["order_by_date","Order by"]]} />{mrp.filter(matches).filter((row)=>Number(row.suggested_order_quantity)>0).map((row,index)=><div className="record-row" key={`${row.component_item_id}-${row.requirement_date}-${index}`}><div><strong>{String(row.component_item)}</strong><span>{String(row.suggested_order_quantity)} required · order by {String(row.order_by_date)}</span></div><button className="secondary" onClick={()=>purchaseFromPlan(row)}>Prepare purchase order</button></div>)}</section>}
          {module === "supply-lab" && <SupplyForecast dataReady={!!workspaceUpdatedAt} snapshot={supplySnapshot} orders={orders as unknown as ForecastOrder[]} error={supplyError || workspaceLoadError} onRefresh={() => void refresh()} refreshing={refreshing} onPlanAction={reviewSupplyAction}/>}
          {module === "reports" && <ReportsWorkspace supabase={supabase} isManager={profile?.role === "manager"}/>}
          {module === "barcodes" && <BarcodeLabels items={items} sellableIds={retailItems.map(item=>item.id)}/>}
          {module === "employees" && profile?.role==="manager" && <EmployeeManagement role={String(profile.role)} onChanged={()=>void refresh()}/>}
          {module === "system" && <>{!operationsReady&&profile?.role==="manager"&&<section className="panel"><h2>Operations database update pending</h2><p>The new catalog, atomic exchange, pickup, and supplier-payment workflows are prepared in the repository release guide. Existing orders and inventory remain available.</p><a href="https://github.com/jacobmurphyy77/GSCM401ERP/blob/main/docs/ERP-RELEASE.md" target="_blank" rel="noreferrer">Open operations release guide</a></section>}<section className="panel"><h2>System & tools</h2><p className="muted">Wasatch Cycle Works connects customer orders, shared inventory, purchasing, production, and financial records.</p><div className="system-tools"><article><h3>Application</h3><p>Next.js · TypeScript · React</p><p>Hosted on GitHub Pages</p></article><article><h3>Data & access</h3><p>Supabase PostgreSQL · Auth · Realtime · Edge Functions</p></article><article><h3>Payments & scanning</h3><p>Stripe sandbox Checkout · Code 128 labels · ZXing camera scanner</p></article><article><h3>Development</h3><p>Built with OpenAI Codex and GitHub.</p><a href="https://github.com/jacobmurphyy77/GSCM401ERP" target="_blank" rel="noreferrer">View source and setup documentation</a></article></div></section><section className="panel"><h2>How the ERP connects</h2><dl><dt>Material requirements</dt><dd>Confirmed bike demand × component quantity per BOM, netted against unreserved stock and incoming purchase orders.</dd><dt>Order-by date</dt><dd>The requirement date moved earlier by the component’s stored lead time.</dd><dt>Financial results</dt><dd>Revenue reflects stored selling prices and discounts. Sales tax is tracked separately; COGS follows the item’s stored inventory cost.</dd><dt>Production quality</dt><dd>Good units, scrap, and actual start/finish times drive yield and throughput measures.</dd></dl></section><EmployeePasswordChange/></>}
          {module === "production" && <>
            <div className="split-grid"><section className="panel"><h2>Release production order</h2><p className="muted">Releasing a build issues its parts into work in process. An employee starts the elapsed-time clock when assembly actually begins.</p><label>Finished bike<select value={selectedBike} onChange={(e)=>setSelectedBike(e.target.value)}>{items.filter(item=>item.item_type==="bike").map(item=><option key={item.id} value={item.id}>{item.name} · {item.sku}</option>)}</select></label><label>Warehouse<select value={selectedWarehouse} onChange={e=>setSelectedWarehouse(e.target.value)}>{locations.filter(location=>location.location_type==="warehouse").map(location=><option key={location.id} value={location.id}>{location.name}</option>)}</select></label><label>Quantity to build<input type="number" min="1" step="1" value={productionQuantity} onChange={e=>setProductionQuantity(Number(e.target.value))}/></label><label>Target finish<input type="datetime-local" required value={productionTarget} onChange={e=>setProductionTarget(e.target.value)}/></label><ProductionCapacityIndicator capacity={buildCapacity} error={supplyError} refreshing={refreshing}/><button className="primary" disabled={busy||refreshing||!buildCapacity.canRelease||!productionTarget} onClick={()=>void runMutation(createProductionOrder)}>Release work order</button></section>
            <section className="panel production-parts-panel"><h2>Parts for this build</h2><p className="muted">Stored bill of materials × the quantity to build. Incoming parts are not yet available to issue.</p><div className="table-scroll"><table><thead><tr><th>Part</th><th>Per bike</th><th>Needed</th><th>Available</th><th>On PO</th><th>Bikes supported</th><th>Next step</th></tr></thead><tbody>{buildRequirements.map(row=><tr key={row.itemId} className={row.limiting?"production-limiting-row":undefined}><td>{row.name}</td><td>{row.perBike}</td><td>{row.required??"—"}</td><td>{row.available}<small>{row.onHand} on hand − {row.reserved} reserved</small></td><td>{row.incoming}</td><td><strong>{row.bikesPossible}</strong>{row.limiting&&<small className="production-limiting-label">Limiting part</small>}</td><td>{row.buy!==null&&row.buy>0?<button className="link-button" onClick={()=>reviewSupplyAction({module:"purchasing",itemId:row.itemId,locationId:selectedWarehouse,quantity:row.buy??0,orderId:plannedOrderId??undefined})}>Review purchase →</button>:row.missing!==null&&row.missing>0?<button className="link-button" onClick={()=>goTo("receiving")}>Open Receiving →</button>:row.required===null?"Enter quantity":"Ready"}</td></tr>)}</tbody></table></div></section></div>
            <section className="panel production-orders-section"><div className="panel-heading"><div><h2>Production orders</h2><p className="muted">Start work, monitor elapsed time, record quality outcomes, and leave shared employee notes.</p></div><button className="secondary" onClick={()=>goTo("reports")}>Open production report →</button></div>{workOrders.filter(matches).length?workOrders.filter(matches).map(work=><ProductionOrderCard key={String(work.id)} work={work as ProductionOrder} itemName={itemName(work.item_id)} locationName={locationName(work.location_id)} notes={productionNotes.filter(note=>note.production_order_id===work.id)} employeeNames={new Map(employeeProfiles.map(employee=>[employee.id,employee.display_name]))} busy={busy} onStart={()=>runMutation(()=>startProductionOrder(work))} onComplete={(good,scrap,reworked,reasonCode,reason)=>runMutation(()=>finishProductionOrder(work,good,scrap,reworked,reasonCode,reason))} onAddNote={note=>runMutation(()=>addProductionNote(work,note))}/>):<div className="empty-state">No production orders yet.</div>}</section>
          </>}
          {module === "purchasing" && <>
            <PurchaseOrderForm key={purchaseDraftVersion} items={items} suppliers={supplierChoices} warehouses={locations.filter(location=>location.location_type==="warehouse")} employeeId={session.user.id} initialSupplier={selectedSupplier} initialWarehouse={selectedWarehouse} initialItem={purchaseDraftVersion?selectedComponent:undefined} initialQuantity={purchaseQuantity} linkedOrder={plannedOrderId??undefined} busy={busy} onCreate={draft=>runMutation(()=>createPurchaseOrder(draft))}/>
            <details className="panel"><summary><strong>Supplier settings, payments & performance</strong></summary><ProcurementSettings onChanged={()=>void refresh()}/><h3>Supplier performance</h3><Rows rows={suppliers} columns={[["supplier_name","Supplier"],["completed_orders","POs"],["on_time_rate","On time"],["average_actual_lead_days","Actual days"],["fill_rate","Fill rate"],["amount_owed","Owed"]]} moneyColumns={["amount_owed"]} percentColumns={["on_time_rate","fill_rate"]}/></details>
            <section className="panel"><div className="panel-heading"><div><h2>Purchase orders</h2><p>Create and send supplier orders here. Delivered quantities are confirmed from the Receiving subtab under Inventory.</p></div><button className="secondary" onClick={()=>goTo("receiving")}>Open Receiving →</button></div>{purchaseOrders.filter(matches).length?purchaseOrders.filter(matches).map((order)=><div className="record-row" key={String(order.id)}><div><strong>PO-{String(order.po_number)} · {money(order.amount)}</strong><span>{supplierChoices.find((supplier)=>supplier.id===order.supplier_id)?.name??"Supplier"} · {order.status==="sent"?(order.delivery_recorded?"Sending recorded":"Sending not recorded"):label(order.status)} · expected {String(order.expected_at)}</span><small>{((order.purchase_order_lines as Row[]|undefined)??[]).map((line)=>`${itemName(line.item_id)}: ${line.quantity_received}/${line.quantity_ordered} received`).join(" · ")}</small></div><button className="secondary" onClick={()=>setDocumentOrderId(String(order.id))}>View / send PO</button></div>):<div className="empty-state">No purchase orders yet.</div>}</section>
          </>}
          {module === "shipments" && <>
            <section className="panel"><div className="panel-heading"><div><h2>Shipment tracking</h2><p>In-app demo tracking with live status and event history.</p></div><span className="live-pill"><i/> Realtime updates</span></div><div className="inline-form"><label>Order to ship<select value={shipmentOrder} onChange={(e)=>setShipmentOrder(e.target.value)}><option value="">Select an open order</option>{unshippedOrders.map((order)=><option key={String(order.id)} value={String(order.id)}>Order {String(order.order_number)} · {money(order.total)}</option>)}</select></label><button className="primary" disabled={!shipmentOrder} onClick={()=>void runMutation(createShipment)}>Create demo tracking</button></div></section>
            {shipments.filter(matches).length?shipments.filter(matches).map((shipment)=>{const events=(shipment.shipment_events as Row[]|undefined)??[];return <article className="panel shipment-card" key={String(shipment.id)}><div className="panel-heading"><div><p className="eyebrow">Order {String(shipment.order_number)}</p><h2>{String(shipment.tracking_code)} · {label(shipment.status)}</h2><p>Estimated delivery {shipment.estimated_at?new Date(String(shipment.estimated_at)).toLocaleDateString():"—"}</p></div><label>Advance status<select value={String(shipment.status)} onChange={(e)=>void runMutation(()=>updateShipment(String(shipment.id),e.target.value))}><option value="processing">Processing</option><option value="packed">Packed</option><option value="in_transit">In transit</option><option value="ready_for_pickup">Ready for pickup</option><option value="delivered">Delivered</option><option value="exception">Exception</option></select></label></div><label>Timeline note<input value={shipmentNote} onChange={(e)=>setShipmentNote(e.target.value)} placeholder="Optional note for this update" /></label><div className="shipment-timeline">{[...events].sort((a,b)=>String(b.occurred_at).localeCompare(String(a.occurred_at))).map((event,index)=><div key={`${String(event.occurred_at)}-${index}`}><i/><span><strong>{label(event.status)}</strong><small>{String(event.note)} · {new Date(String(event.occurred_at)).toLocaleString()}</small></span></div>)}</div></article>}):<div className="empty-state">No shipments yet. Create a demo tracking record from an open order.</div>}
          </>}
        </>

      </section>
      <PurchaseOrderDocument supabase={supabase} orderId={documentOrderId} onClose={()=>setDocumentOrderId(null)} onRecorded={refresh}/>
      <OrderJourneyDrawer feedback={notice} order={activeOrder} locations={locations} open={orderJourneyOpen} busy={busy} onClose={()=>setOrderJourneyOpen(false)} onAdvance={(id,action)=>runMutation(()=>advanceOrder(id,action))} onNavigate={module=>{setOrderJourneyOpen(false);if(module==="returns"&&activeOrder)setReturnOrder(activeOrder.id);goTo(module,module==="shipments"?activeOrder?.id:undefined);}}>{activeOrder && <ConnectedOrderSupply order={activeOrder} snapshot={supplySnapshot} error={supplyError} onPlanAction={reviewSupplyAction} onNavigate={(module,recordId) => { setOrderJourneyOpen(false); goTo(module,recordId); }}/>}</OrderJourneyDrawer>
    </main>
  );
}

function Rows({rows,columns,moneyColumns=[],percentColumns=[]}:{rows:Row[];columns:[string,string][];moneyColumns?:string[];percentColumns?:string[]}) {
  if(!rows.length) return <div className="empty-state">No records yet. Add a transaction to populate this view.</div>;
  return <div className="table-scroll"><table><thead><tr>{columns.map(([key,title])=><th key={key}>{title}</th>)}</tr></thead><tbody>{rows.map((row,index)=><tr key={String(row.id??row.order_id??index)}>{columns.map(([key])=><td key={key}>{row[key]===null||row[key]===undefined?"—":moneyColumns.includes(key)?money(row[key]):percentColumns.includes(key)?`${(Number(row[key]??0)*100).toFixed(1)}%`:label(row[key])}</td>)}</tr>)}</tbody></table></div>;
}

function InventoryByItem({rows,movements,financialEntries,financeError,movementError,focusedOrderId,locations,employees,orders,purchaseOrders,returns,busy,onManualAdjust}:{rows:Row[];movements:Row[];financialEntries:Row[];financeError:string;movementError:string;focusedOrderId:string|null;locations:Location[];employees:EmployeeProfile[];orders:Row[];purchaseOrders:Row[];returns:Row[];busy:boolean;onManualAdjust:(itemId:string,locationId:string,delta:number)=>Promise<boolean>}) {
  const [expandedOrderId,setExpandedOrderId]=useState<string|null>(null);
  const isExpanded=(id:string)=>expandedOrderId===id||(focusedOrderId===id&&expandedOrderId!==`collapsed:${id}`);
  const grouped = new Map<string,{itemName:string;sku:string;locations:Row[]}>();
  for (const row of rows) {
    const itemId = String(row.item_id ?? `${row.sku ?? ""}-${row.item_name ?? ""}`);
    const group = grouped.get(itemId) ?? { itemName: String(row.item_name ?? "Unnamed item"), sku: String(row.sku ?? ""), locations: [] };
    group.locations.push(row);
    grouped.set(itemId, group);
  }
  const items = [...grouped.entries()].sort(([,a],[,b]) => a.itemName.localeCompare(b.itemName) || a.sku.localeCompare(b.sku));
  if(!items.length) return <div className="empty-state">No inventory items match this view.</div>;
  return <div className="inventory-by-item">{items.map(([itemId,item]) => {
    const report = inventoryActivityReport(movements.filter((movement) => String(movement.item_id) === itemId&&(!focusedOrderId||movement.reference_id===focusedOrderId)), locations, employees, {orders,purchaseOrders,returns});
    return <details className="inventory-item-card" open={focusedOrderId?true:undefined} key={`${itemId}:${focusedOrderId??"all"}`} aria-label={`${item.itemName} inventory`}>
      <summary className="inventory-item-heading"><div><h3>{item.itemName}</h3><span>{item.sku}</span></div><small>{item.locations.length} {item.locations.length === 1 ? "location" : "locations"} · {report.length} {report.length === 1 ? "change" : "changes"}</small></summary>
      <div className="table-scroll"><table aria-label={`${item.itemName} inventory by location`}><thead><tr><th>Location</th><th>On hand</th><th>Reserved</th><th>Available</th><th>Value</th></tr></thead><tbody>{[...item.locations].sort((a,b) => String(a.location_name ?? "").localeCompare(String(b.location_name ?? ""))).map((location,index) => <tr key={String(location.location_id ?? index)}><td>{label(location.location_name)}</td><td>{label(location.on_hand)}</td><td>{label(location.reserved)}</td><td>{label(location.available)}</td><td>{money(location.inventory_value)}</td></tr>)}</tbody></table></div>
      <ManualInventoryAdjustment itemId={itemId} itemName={item.itemName} stock={item.locations} busy={busy} onAdjust={onManualAdjust}/>
      <section className="inventory-adjustment-report" aria-label={`${item.itemName} inventory activity report`}><div className="inventory-report-heading"><div><h4>Inventory Activity Report</h4><p>Sales, returns, supplier receipts, production, transfers, and manual adjustments. Select an order reference to see its saved financial figures.</p></div><small>{report.length} {report.length === 1 ? "record" : "records"}</small></div>
        {movementError&&<p role="status">{movementError} Stock deductions are not confirmed.</p>}{report.length||focusedOrderId ? <div className="table-scroll"><table><thead><tr><th>Date</th><th>Location / route</th><th>Change</th><th>Employee</th><th>Reason code</th></tr></thead><tbody>{!report.length&&focusedOrderId&&<><tr><td colSpan={5}>No saved stock issue was found for this order and item. Check its fulfillment and payment status.</td></tr><InventorySaleFigures orderId={focusedOrderId} entries={financialEntries} error={financeError} expectedTax={orders.find(order=>order.id===focusedOrderId)?.tax_amount}/></>}{report.map((entry) => <Fragment key={entry.id}><tr><td>{formatMovementDate(entry.createdAt)}</td><td>{entry.location}</td><td><span className={`inventory-change ${entry.tone}`}>{entry.change}</span></td><td>{entry.employee}</td><td>{entry.orderId?<button type="button" className="link-button" aria-expanded={isExpanded(entry.orderId)} onClick={()=>setExpandedOrderId(isExpanded(entry.orderId!)?`collapsed:${entry.orderId}`:entry.orderId!)}>{entry.reasonCode}</button>:<strong>{entry.reasonCode}</strong>}</td></tr>{entry.orderId&&(isExpanded(entry.orderId))&&<InventorySaleFigures orderId={entry.orderId} entries={financialEntries} error={financeError} expectedTax={orders.find(order=>order.id===entry.orderId)?.tax_amount}/>}</Fragment>)}</tbody></table></div> : <p className="inventory-report-empty">No inventory activity has been recorded for this item.</p>}
      </section>
    </details>;
  })}</div>;
}

function InventorySaleFigures({orderId,entries,error,expectedTax}:{orderId:string;entries:Row[];error:string;expectedTax:unknown}){
  const saved=entries.filter(entry=>entry.reference_id===orderId);
  const net=(account:string)=>Math.round(saved.filter(entry=>entry.account===account).reduce((sum,entry)=>sum+Number(entry.credit)-Number(entry.debit),0)*100)/100;
  const revenue=net("Revenue"),cost=-net("Cost of Goods Sold"),confirmed=saved.some(entry=>entry.account==="Revenue")&&saved.some(entry=>entry.account==="Cost of Goods Sold");
  return <tr className="inventory-sale-figures"><td colSpan={5}>{error?<span>{error} Financial changes are not confirmed.</span>:!confirmed?<span>Saved revenue and cost entries could not both be confirmed for this sale. Refresh data or check payment posting.</span>:<><span><strong>Entire sale:</strong> Revenue <b>{money(revenue)}</b> · Cost of goods sold <b>{money(cost)}</b> · Gross profit <b>{money(Math.round((revenue-cost)*100)/100)}</b> · Tax collected <b>{saved.some(entry=>entry.account==="Sales Tax Payable")?money(net("Sales Tax Payable")):expectedTax!==null&&expectedTax!==undefined&&Number(expectedTax)===0?money(0):"Not confirmed"}</b></span><small>Saved financial entries, updated automatically. Tax is separate from revenue; returns have separate postings.</small></>}</td></tr>;
}

function ManualInventoryAdjustment({itemId,itemName,stock,busy,onAdjust}:{itemId:string;itemName:string;stock:Row[];busy:boolean;onAdjust:(itemId:string,locationId:string,delta:number)=>Promise<boolean>}) {
  const [open,setOpen]=useState(false),[locationId,setLocationId]=useState(String(stock[0]?.location_id??"")),[delta,setDelta]=useState(""),[confirmed,setConfirmed]=useState(false);
  const quantity=Number(delta),validQuantity=Number.isSafeInteger(quantity)&&quantity!==0,location=stock.find(row=>String(row.location_id)===locationId);
  async function submit(){if(!validQuantity||!confirmed||!locationId)return;const posted=await onAdjust(itemId,locationId,quantity);if(!posted)return;setDelta("");setConfirmed(false);setOpen(false);}
  return <section className="manual-adjustment"><button className="secondary" onClick={()=>setOpen(current=>!current)}>{open?'Close manual adjustment':`Manually adjust ${itemName}`}</button>{open&&<div className="manual-adjustment-form"><div><h4>Manual inventory adjustment</h4><p>Use this only for a verified correction that is not a cycle count, damage event, transfer, or supplier receipt.</p></div><label>Location<select value={locationId} onChange={event=>{setLocationId(event.target.value);setConfirmed(false);}}>{stock.map(row=><option key={String(row.location_id)} value={String(row.location_id)}>{String(row.location_name)} · {String(row.on_hand)} on hand</option>)}</select></label><label>Quantity change<input aria-label={`Manual quantity change for ${itemName}`} type="number" step="1" value={delta} onChange={event=>{setDelta(event.target.value);setConfirmed(false);}} placeholder="For example, -2 or 5"/></label>{delta&&!validQuantity&&<p className="footnote" role="alert">Enter a whole, non-zero quantity change.</p>}<label className="manual-confirm"><input type="checkbox" checked={confirmed} disabled={!quantity} onChange={event=>setConfirmed(event.target.checked)}/><span>I confirm this will change {itemName} at {String(location?.location_name??'the selected location')} by {quantity>0?`+${quantity}`:quantity||'the entered quantity'}.</span></label><button className="primary" disabled={busy||!validQuantity||!confirmed} onClick={()=>void submit()}>{busy?'Posting adjustment…':'Post confirmed manual adjustment'}</button></div>}</section>;
}

type InventoryActivityReportEntry = { id:string; createdAt:string; location:string; change:string; employee:string; reasonCode:string; orderId?:string; tone:"positive"|"negative"|"transfer" };

function inventoryActivityReport(movements:Row[],locations:Location[],employees:EmployeeProfile[],references:{orders:Row[];purchaseOrders:Row[];returns:Row[]}) {
  const locationNames = new Map(locations.map((location) => [location.id,location.name]));
  const employeeNames = new Map(employees.map((employee) => [employee.id,employee.display_name]));
  const report:InventoryActivityReportEntry[] = [];
  const transfers = new Map<string,Row[]>();
  for (const movement of movements) {
    if (movement.reference_type === "transfer") {
      const key = String(movement.reference_id || [movement.created_at,movement.actor_id,Math.abs(Number(movement.quantity_delta))].join(":"));
      transfers.set(key,[...(transfers.get(key) ?? []),movement]);
      continue;
    }
    const quantity = Number(movement.quantity_delta);
    report.push({
      id:String(movement.id),createdAt:String(movement.created_at ?? ""),
      location:locationNames.get(String(movement.location_id)) ?? "Unknown location",
      change:quantity > 0 ? `+${quantity}` : String(quantity),reasonCode:inventoryReasonCode(movement,references),
      employee:employeeNames.get(String(movement.actor_id)) || "System / imported record",
      orderId:movement.reference_type==="sales_order"?String(movement.reference_id):undefined,
      tone:quantity > 0 ? "positive" : "negative",
    });
  }
  for (const [key,entries] of transfers) {
    const outbound = entries.filter((entry) => Number(entry.quantity_delta) < 0);
    const inbound = entries.filter((entry) => Number(entry.quantity_delta) > 0);
    const pairs = Math.max(outbound.length,inbound.length);
    for (let index=0;index<pairs;index+=1) {
      const from = outbound[index], to = inbound[index], movement = from ?? to;
      if (!movement) continue;
      const fromName = from ? locationNames.get(String(from.location_id)) ?? "Unknown location" : "Unknown source";
      const toName = to ? locationNames.get(String(to.location_id)) ?? "Unknown location" : "Unknown destination";
      report.push({
        id:`${key}-${index}`,createdAt:String(movement.created_at ?? ""),
        location:`${fromName} → ${toName}`,change:String(Math.abs(Number(movement.quantity_delta))),employee:employeeNames.get(String(movement.actor_id)) || "System / imported record",
      reasonCode:"TRANSFER",tone:"transfer",
      });
    }
  }
  return report.sort((a,b) => b.createdAt.localeCompare(a.createdAt));
}

function formatMovementDate(value:string) {
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? "—" : date.toLocaleString();
}
