import { test, expect, Page, Route } from "@playwright/test";
import fixture from "./fixtures.json";
import { phoneRelay } from "./phone-relay";
import { BinaryBitmap, DecodeHintType, HybridBinarizer, QRCodeReader, RGBLuminanceSource } from "@zxing/library";

// Local-only UI contract fixtures. Never use a production user/session or write to Supabase.
type Row = Record<string, unknown>;
const data = fixture.tables as unknown as Record<string, Row[]>;
const manager = { id: fixture.managerId, aud: "authenticated", role: "authenticated", email: "mock.manager@example.test", email_confirmed_at: "2026-01-01T00:00:00Z", phone: "", app_metadata: { provider: "email", providers: ["email"] }, user_metadata: { display_name: "Fixture Manager" }, identities: [], created_at: "2026-01-01T00:00:00Z" };
const encoded = (value: object) => Buffer.from(JSON.stringify(value)).toString("base64url");
const fakeToken = `${encoded({ alg: "HS256", typ: "JWT" })}.${encoded({ sub: manager.id, aud: "authenticated", role: "authenticated", exp: 4102444800, iat: 1767225600 })}.MOCK-NOT-A-REAL-SIGNATURE`;
const fakeSession = { access_token: fakeToken, refresh_token: "MOCK-REFRESH-NOT-A-CREDENTIAL", expires_in: 86400, expires_at: 4102444800, token_type: "bearer", user: manager };

type WorkflowState={tables:Record<string,Row[]>;failOrders?:boolean;failSupply?:boolean;dispatchMissing?:boolean;failReceipt?:boolean;lostReceiptReply?:boolean;failManual?:boolean;failPurchase?:boolean;mutations:string[];requests?:{name:string;body:Row}[]};
type PosMock={calls:number;verifyPaid?:boolean;failCreate?:boolean;actions?:string[]};
async function setup(page: Page, authenticated = true, pos?: PosMock, workflow?:WorkflowState) {
  const tables=workflow?.tables??(pos?structuredClone(data):data);
  const unexpected: string[] = [];
  await page.addInitScript(() => {
    const state = window as Window & { mockCameraCalls?: number };
    state.mockCameraCalls = 0;
    if (navigator.mediaDevices) Object.defineProperty(navigator.mediaDevices, "getUserMedia", { configurable: true, value: async () => {
      state.mockCameraCalls = (state.mockCameraCalls ?? 0) + 1;
      throw new DOMException("Local UI fixture deliberately denies camera hardware", "NotAllowedError");
    } });
  });
  await page.routeWebSocket(/supabase\.co/, (socket) => socket.close());
  await page.route("https://skfmrqrsmnsmoniyuzdq.supabase.co/**", async (route: Route) => {
    const request = route.request(), url = new URL(request.url());
    const headers = { "content-type": "application/json", "access-control-allow-origin": "*", "access-control-allow-headers": "*", "access-control-allow-methods": "GET,POST,OPTIONS,HEAD" };
    if (request.method() === "OPTIONS") return route.fulfill({ status: 200, headers, body: "{}" });
    if (url.pathname.startsWith("/auth/v1/user")) return route.fulfill({ status: 200, headers, body: JSON.stringify(manager) });
    if (url.pathname.startsWith("/auth/v1/token")) return route.fulfill({ status: 200, headers, body: JSON.stringify(fakeSession) });
    if (url.pathname === '/rest/v1/rpc/fulfillment_snapshot') {
      if (workflow?.failSupply) return route.fulfill({status:400,headers,body:JSON.stringify({message:'Supply check temporarily unavailable'})});
      const snapshot = { as_of: new Date().toISOString(), items: tables.items, locations: tables.locations, inventory: tables.inventory,
        bom: tables.bom_lines, links: tables.order_work_links ?? [],
        purchase_orders: tables.purchase_orders.map(purchase => ({...purchase, lines: tables.purchase_order_lines.filter(line => line.purchase_order_id === purchase.id)})),
        production_orders: tables.production_orders.map(work => ({...work,components_issued:true})),
        demand: tables.sales_orders.filter(order => order.payment_status === 'paid' && ['confirmed','fulfilled'].includes(String(order.status))).flatMap(order => ((order.sales_order_lines ?? tables.sales_order_lines.filter(line => line.order_id === order.id)) as Row[]).map(line => ({...line,order_id:order.id,location_id:order.location_id}))),
      };
      return route.fulfill({status:200,headers,body:JSON.stringify(snapshot)});
    }
    if (url.pathname === "/functions/v1/manage-employees") {
      const body = request.postDataJSON();
      if (body.action !== "list") { unexpected.push(`Mock rejected employee mutation ${body.action}`); return route.fulfill({ status: 400, headers, body: JSON.stringify({ error: "UI fixture does not create accounts" }) }); }
      return route.fulfill({ status: 200, headers, body: JSON.stringify({ employees: [{ id: manager.id, display_name: "Fixture Manager", email: manager.email, role: "manager", last_sign_in_at: "2026-11-17T08:00:00Z" }] }) });
    }
    if (workflow && url.pathname === "/functions/v1/send-order-receipt" && request.method() === "POST") {
      const body=request.postDataJSON();workflow.mutations.push("send-order-receipt");
      const order=tables.sales_orders.find(row=>row.id===body.order_id);
      const customer=tables.customers.find(row=>row.id===order?.customer_id);
      return route.fulfill({status:200,headers,body:JSON.stringify({sent:true,recipient:customer?.email,message:`Receipt sent to ${customer?.email}.`})});
    }
    if (pos && url.pathname === "/functions/v1/pos-checkout" && request.method() === "POST") {
      const body=request.postDataJSON();pos.actions?.push(body.action);
      const order=tables.sales_orders.find(row=>row.id===fixture.customerOrderId)!;
      if(body.action==='create'){
        pos.calls+=1;await new Promise(resolve=>setTimeout(resolve,150));
        if(pos.failCreate)return route.fulfill({status:503,headers,body:JSON.stringify({error:'Stripe is temporarily unavailable. Resume this checkout before trying again.'})});
        Object.assign(order,{status:'placed',payment_status:'unpaid',created_by:manager.id,checkout_channel:'pos',checkout_request_id:body.request_id,stripe_checkout_session_id:'cs_test_posmock'});
        return route.fulfill({status:200,headers,body:JSON.stringify({url:'https://checkout.stripe.com/c/pay/cs_test_posmock',session_id:'cs_test_posmock',order_id:order.id})});
      }
      if(body.action==='cancel'){
        order.status='cancelled';
        return route.fulfill({status:200,headers,body:JSON.stringify({cancelled:true,order_id:order.id,request_id:order.checkout_request_id})});
      }
      if(body.action==='verify'){
        const paid=pos.verifyPaid!==false;if(paid)Object.assign(order,{status:'closed',payment_status:'paid'});
        return route.fulfill({status:200,headers,body:JSON.stringify({paid,order_id:order.id,order_number:order.order_number,total:order.total,request_id:order.checkout_request_id})});
      }
    }
    if(workflow&&url.pathname.startsWith('/rest/v1/rpc/')&&request.method()==='POST'){
      const name=url.pathname.split('/').at(-1)!;const body=request.postDataJSON();workflow.mutations.push(name);workflow.requests?.push({name,body});
      if(name==='create_purchase_order'||name==='create_order_purchase'){
        if(workflow.failPurchase)return route.fulfill({status:400,headers,body:JSON.stringify({message:'Supplier order could not be confirmed'})});
        const existing=tables.purchase_orders.find(row=>row.client_request_id===body.p_request_id);
        if(existing)return route.fulfill({status:200,headers,body:JSON.stringify(existing.id)});
        const id='93000000-0000-0000-0000-'+String(tables.purchase_orders.length+1).padStart(12,'0');
        const lines=(body.p_lines as Row[]).map((line,index)=>({id:`${id}-${index}`,item_id:line.item_id,quantity_ordered:line.quantity,quantity_received:0,unit_cost:line.unit_cost,purchase_order_id:id}));
        const amount=lines.reduce((sum,line)=>sum+Number(line.quantity_ordered)*Number(line.unit_cost),0);
        tables.purchase_orders.unshift({id,po_number:1000+tables.purchase_orders.length,supplier_id:body.p_supplier_id,location_id:body.p_location_id,status:'sent',amount,ordered_at:'2026-12-01',expected_at:'2026-12-08',created_by:manager.id,client_request_id:body.p_request_id,purchase_order_lines:lines});
        tables.purchase_order_lines.push(...lines);
        return route.fulfill({status:200,headers,body:JSON.stringify(id)});
      }
      if(name==='record_supplier_payment'){
        const purchase=tables.purchase_orders.find(row=>row.id===body.p_order_id)!;
        const payments=tables.supplier_payments??(tables.supplier_payments=[]);
        if(!payments.some(row=>row.purchase_order_id===body.p_order_id&&row.payment_reference===body.p_reference))payments.push({id:`payment-${payments.length}`,purchase_order_id:body.p_order_id,amount:body.p_amount,payment_reference:body.p_reference,paid_at:new Date().toISOString()});
        const paid=payments.filter(row=>row.purchase_order_id===body.p_order_id).reduce((sum,row)=>sum+Number(row.amount),0);
        return route.fulfill({status:200,headers,body:JSON.stringify({amount_paid:paid,amount_owed:Number(purchase.amount)-paid,status:purchase.status})});
      }
      if(name==='complete_production_order'){
        const work=tables.production_orders.find(row=>row.id===body.p_work_order_id)!;
        Object.assign(work,{quantity_good:body.p_good,quantity_scrapped:body.p_scrapped,quantity_reworked:body.p_reworked,quality_reason_code:body.p_quality_reason_code,quality_reason:body.p_quality_reason,status:'completed',finished_at:new Date().toISOString()});
        return route.fulfill({status:200,headers,body:JSON.stringify(work.rolled_up_cost)});
      }
      if(name==='start_production_order'){
        const work=tables.production_orders.find(row=>row.id===body.p_work_order_id)!;Object.assign(work,{status:'in_progress',started_at:new Date().toISOString()});
        return route.fulfill({status:200,headers,body:JSON.stringify(work.started_at)});
      }
      if(name==='add_production_order_note'){
        const notes=tables.production_order_notes??(tables.production_order_notes=[]),id=`note-${notes.length}`;
        notes.push({id,production_order_id:body.p_work_order_id,note:body.p_note,created_by:manager.id,created_at:new Date().toISOString()});
        return route.fulfill({status:200,headers,body:JSON.stringify(id)});
      }
      if(name==='record_purchase_order_dispatch'){
        const records=tables.purchase_order_dispatches??(tables.purchase_order_dispatches=[]);
        const entry={id:body.p_request_id,purchase_order_id:body.p_order_id,method:body.p_method,recipient:body.p_recipient,reference:body.p_reference,recorded_at:new Date().toISOString()};
        if(!records.some(row=>row.id===entry.id))records.push(entry);
        return route.fulfill({status:200,headers,body:JSON.stringify(entry)});
      }
      if(name==='confirm_purchase_order_receipt'){
        if(workflow.failReceipt)return route.fulfill({status:400,headers,body:JSON.stringify({message:'Receipt is temporarily blocked'})});
        const batches=tables.purchase_receipt_batches??(tables.purchase_receipt_batches=[]);
        const previous=batches.find(row=>row.request_id===body.p_request_id);
        if(previous)return route.fulfill({status:200,headers,body:JSON.stringify(previous.result)});
        const purchase=tables.purchase_orders.find(row=>row.id===body.p_order_id);
        if(!purchase)throw new Error('Mock purchase order missing');
        const movements=tables.inventory_movements??(tables.inventory_movements=[]),now=new Date().toISOString();
        for(const received of body.p_lines as Row[]){
          if(received.confirmed!==true)throw new Error('Mock requires quantity confirmation');
          const line=(purchase.purchase_order_lines as Row[]).find(row=>row.item_id===received.item_id)!;
          line.quantity_received=Number(line.quantity_received)+Number(received.quantity);
          for(const stock of [tables.inventory,tables.inventory_by_location]){
            const row=stock.find(entry=>entry.item_id===received.item_id&&entry.location_id===purchase.location_id);
            if(row){row.on_hand=Number(row.on_hand)+Number(received.quantity);row.available=Number(row.on_hand)-Number(row.reserved??0);}
          }
          movements.push({id:`receipt-${movements.length}`,item_id:received.item_id,location_id:purchase.location_id,quantity_delta:received.quantity,reason_code:'PURCHASE_RECEIPT',reference_type:'purchase_order',reference_id:purchase.id,actor_id:manager.id,created_at:now});
        }
        purchase.status=(purchase.purchase_order_lines as Row[]).every(line=>Number(line.quantity_received)>=Number(line.quantity_ordered))?'received':'partially_received';
        const result={order_id:purchase.id,status:purchase.status,line_count:body.p_lines.length,received_by:manager.id};
        batches.push({request_id:body.p_request_id,purchase_order_id:purchase.id,posted_by:manager.id,result});
        if(workflow.lostReceiptReply)return route.fulfill({status:400,headers,body:JSON.stringify({message:'Receipt response was lost after posting'})});
        return route.fulfill({status:200,headers,body:JSON.stringify(result)});
      }
      if(name==='confirm_manual_inventory_adjustment'){
        if(workflow.failManual)return route.fulfill({status:400,headers,body:JSON.stringify({message:'Adjustment blocked for audit test'})});
        if(body.p_confirmed!==true)throw new Error('Mock requires manual confirmation');
        for(const stock of [tables.inventory,tables.inventory_by_location]){
          const row=stock.find(entry=>entry.item_id===body.p_item_id&&entry.location_id===body.p_location_id);
          if(row){row.on_hand=Number(row.on_hand)+Number(body.p_delta);row.available=Number(row.on_hand)-Number(row.reserved??0);}
        }
        const movements=tables.inventory_movements??(tables.inventory_movements=[]);
        movements.push({id:`manual-${movements.length}`,item_id:body.p_item_id,location_id:body.p_location_id,quantity_delta:body.p_delta,reason_code:'MANUAL_ADJUSTMENT',reference_type:'adjustment',actor_id:manager.id,created_at:new Date().toISOString()});
        const stock=tables.inventory.find(row=>row.item_id===body.p_item_id&&row.location_id===body.p_location_id)!;
        return route.fulfill({status:200,headers,body:JSON.stringify(stock.on_hand)});
      }
      const order=tables.sales_orders.find(row=>row.id===body.p_order_id||tables.shipments.some(shipment=>shipment.id===body.p_shipment_id&&shipment.order_id===row.id));
      if(!order)throw new Error('Mock workflow order missing');
      const shipment=tables.shipments.find(row=>row.order_id===order.id)!;
      if(name==='fulfill_sales_order'){
        order.status='fulfilled';order.fulfilled_at=new Date().toISOString();
        for(const line of order.sales_order_lines as Row[]){line.reserved_quantity=0;line.fulfilled_quantity=line.quantity;}
      }else if(name==='update_demo_shipment'||name==='advance_order_fulfillment'){
        const status=body.p_status??(body.p_action==='collected'?'delivered':'ready_for_pickup');
        shipment.status=status;shipment.updated_at=new Date().toISOString();
        const events=(shipment.shipment_events??[]) as Row[];events.push({status,note:body.p_note??'Customer pickup handoff recorded',occurred_at:shipment.updated_at});shipment.shipment_events=events;
        if(status==='delivered')order.status='closed';
        if(status==='ready_for_pickup')order.status='fulfilled';
      }else throw new Error('Unexpected mocked workflow RPC '+name);
      order.shipments=[shipment];
      return route.fulfill({status:200,headers,body:JSON.stringify({order_id:order.id,status:order.status,shipment_status:shipment.status})});
    }
    if (!url.pathname.startsWith("/rest/v1/") || !["GET", "HEAD"].includes(request.method())) {
      unexpected.push(`${request.method()} ${url.pathname}`);
      return route.fulfill({ status: 400, headers, body: JSON.stringify({ message: "External writes are blocked by the local UI fixture" }) });
    }
    const table = url.pathname.slice("/rest/v1/".length);
    if(workflow?.dispatchMissing&&table==='purchase_order_dispatches')return route.fulfill({status:404,headers,body:JSON.stringify({message:'Dispatch migration not installed',code:'PGRST205'})});
    // Use a completed 500 response: the SDK automatically retries 503 on its own timers.
    if(workflow?.failOrders&&table==='sales_orders')return route.fulfill({status:500,headers,body:JSON.stringify({message:'Local fixture temporarily rejects order refresh'})});
    let rows = [...(tables[table] ?? [])];
    if(table==='purchase_orders'&&url.searchParams.get('select')?.includes('suppliers('))rows=rows.map(order=>({...order,suppliers:tables.suppliers.find(supplier=>supplier.id===order.supplier_id),locations:tables.locations.find(location=>location.id===order.location_id),purchase_order_lines:(order.purchase_order_lines as Row[]).map(line=>({...line,items:tables.items.find(item=>item.id===line.item_id)}))}));
    for (const [field, filter] of url.searchParams.entries()) {
      if (filter.startsWith("eq.")) rows = rows.filter((row) => String(row[field]) === filter.slice(3));
      if (filter.startsWith("in.(")) { const allowed = filter.slice(4, -1).split(","); rows = rows.filter((row) => allowed.includes(String(row[field]))); }
    }
    const order = url.searchParams.get("order");
    if (order) { const [field, direction] = order.split(/[.,]/); rows.sort((a, b) => String(a[field] ?? "").localeCompare(String(b[field] ?? "")) * (direction === "desc" ? -1 : 1)); }
    const count = rows.length;
    const offset = Number(url.searchParams.get("offset") ?? 0), limit = Number(url.searchParams.get("limit") ?? 1000);
    rows = rows.slice(offset, offset + limit);
    const single = request.headers().accept?.includes("application/vnd.pgrst.object+json");
    return route.fulfill({ status: 200, headers: { ...headers, "content-range": `0-${Math.max(0, rows.length - 1)}/${count}` }, body: request.method() === "HEAD" ? "" : JSON.stringify(single ? rows[0] ?? null : rows) });
  });
  await page.route("**/*", async (route) => {
    const address = new URL(route.request().url());
    if (["127.0.0.1", "localhost", "skfmrqrsmnsmoniyuzdq.supabase.co"].includes(address.hostname)) return route.fallback();
    unexpected.push(`Blocked unexpected network host ${address.hostname}`); return route.abort();
  });
  if (authenticated) {
    await page.context().addCookies([{ name: "sb-skfmrqrsmnsmoniyuzdq-auth-token", value: `base64-${encoded(fakeSession)}`, domain: "127.0.0.1", path: "/", sameSite: "Lax" }]);
    await page.addInitScript((session) => localStorage.setItem("sb-skfmrqrsmnsmoniyuzdq-auth-token", JSON.stringify(session)), fakeSession);
  }
  return unexpected;
}

async function employee(page: Page, pos?: PosMock, workflow?:WorkflowState) {
  const unexpected = await setup(page, true, pos, workflow);
  await page.goto("/GSCM401ERP/employee/");
  await expect(page.getByRole("heading", { name: "Good day, team" })).toBeVisible();
  await expect(page.getByRole("heading", { name: "What needs attention?" })).toBeVisible();
  return unexpected;
}

test('simple operations overview follows an order and live planning drafts work without posting it', async ({page}, testInfo) => {
  const tables = structuredClone(data);
  tables.inventory = tables.inventory.map(stock => ({...stock,on_hand:0,reserved:0}));
  tables.production_orders = [];
  tables.purchase_orders = [];
  for (const order of tables.sales_orders) if (order.status === 'confirmed') for (const line of order.sales_order_lines as Row[]) line.reserved_quantity = 0;
  const workflow: WorkflowState = {tables,mutations:[]};
  const errors: string[] = [];
  page.on('pageerror', failure => errors.push(failure.message));
  const unexpected = await setup(page,true,undefined,workflow);
  await page.goto('/GSCM401ERP/employee/');
  await expect(page.getByRole('heading',{name:'What needs attention?'})).toBeVisible();
  await expect(page.getByRole('heading',{name:'Follow one order'})).toBeVisible();
  await page.screenshot({path:testInfo.outputPath('connected-overview.png'),fullPage:true});
  await page.getByText('Can we fulfill a new request?',{exact:true}).click();
  await page.getByLabel('Quantity',{exact:true}).fill('50');
  await expect(page.getByText('Some components need purchasing.',{exact:true})).toBeVisible();
  await expect(page.getByRole('table',{name:'Components for the remaining demand'})).toBeVisible();
  await page.screenshot({path:testInfo.outputPath('live-fulfillment-check.png'),fullPage:true});
  const inputValue = await page.getByLabel('Quantity',{exact:true}).inputValue();
  const selectedBike = await page.getByRole('combobox',{name:'Bike',exact:true}).inputValue();
  const selectedStore = await page.getByRole('combobox',{name:'Pickup store',exact:true}).inputValue();
  tables.inventory = tables.inventory.map(stock => ({...stock,on_hand:100000,reserved:0}));
  tables.items.reverse(); tables.locations.reverse();
  await page.getByRole('button',{name:'Refresh',exact:true}).click();
  await expect(page.getByText('Finished stock covers the request.',{exact:true})).toBeVisible();
  expect(await page.getByLabel('Quantity',{exact:true}).inputValue()).toBe(inputValue);
  expect(await page.getByRole('combobox',{name:'Bike',exact:true}).inputValue()).toBe(selectedBike);
  expect(await page.getByRole('combobox',{name:'Pickup store',exact:true}).inputValue()).toBe(selectedStore);
  workflow.failSupply = true;
  await page.getByRole('button',{name:'Refresh',exact:true}).click();
  await expect(page.getByText(/Showing the last successful supply check/)).toBeVisible();
  workflow.failSupply = false;
  tables.inventory = tables.inventory.map(stock => ({...stock,on_hand:0,reserved:0}));
  await page.getByRole('button',{name:'Refresh',exact:true}).click();
  await expect(page.getByText('Some components need purchasing.',{exact:true})).toBeVisible();
  await page.getByRole('button',{name:'Follow this order →',exact:true}).click();
  const journey = page.getByRole('dialog');
  await expect(journey.getByRole('heading',{name:'How the business supports this order'})).toBeVisible();
  await journey.getByText('Check this order’s remaining supply',{exact:true}).click();
  await expect(journey.getByRole('button',{name:'Review purchase →'}).first()).toBeVisible();
  await page.screenshot({path:testInfo.outputPath('connected-order-journey.png'),fullPage:true});
  await journey.getByRole('button',{name:'Review purchase →'}).first().click();
  await expect(page.getByRole('region',{name:'Linked work draft'})).toBeVisible();
  await expect(page.getByRole('region',{name:'Current order handoff'})).toBeVisible();
  expect(workflow.mutations).toEqual([]);
  expect(unexpected).toEqual([]); expect(errors).toEqual([]);
});

test("employee task queues, generated labels, inventory scanner, reports and manager form", async ({ page }) => {
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  const tables = structuredClone(data);
  const streetBike = tables.items.find((item) => item.sku === "BIKE-STREET")!;
  const loganStore = tables.locations.find((location) => location.name === "Logan Storefront")!;
  const loganWarehouse = tables.locations.find((location) => location.name === "Logan Warehouse")!;
  const purchase=tables.purchase_orders[0],saleOrder=tables.sales_orders.find(order=>order.id===fixture.customerOrderId)??tables.sales_orders[0],returned={id:"return-reason-example",order_id:saleOrder.id,item_id:streetBike.id,location_id:loganStore.id,quantity:1,reason_code:"TEST",disposition:"restock",refund_amount:0,created_at:"2026-11-30T21:00:00.000Z"},returnOrder=saleOrder;tables.returns.push(returned);
  saleOrder.status="fulfilled";saleOrder.payment_status="paid";
  saleOrder.sales_order_lines=(saleOrder.sales_order_lines as Row[]).map(line=>({...line,fulfilled_quantity:line.quantity,reserved_quantity:0}));
  tables.sales_orders.push({...saleOrder,id:"task-online-preparation",order_number:9999,checkout_channel:"online",status:"confirmed",sales_order_lines:(saleOrder.sales_order_lines as Row[]).map(line=>({...line,fulfilled_quantity:0,reserved_quantity:line.quantity}))});
  tables.inventory_movements = [
    { id:"customer-return",item_id:streetBike.id,location_id:loganStore.id,quantity_delta:1,reason_code:"CUSTOMER_RETURN",reference_type:"return",reference_id:returned.id,actor_id:manager.id,created_at:"2026-11-30T21:00:00.000Z" },
    { id:"supplier-receipt",item_id:streetBike.id,location_id:loganWarehouse.id,quantity_delta:12,reason_code:"PURCHASE_RECEIPT",reference_type:"purchase_order",reference_id:purchase.id,actor_id:manager.id,created_at:"2026-11-30T20:00:00.000Z" },
    { id:"pos-sale",item_id:streetBike.id,location_id:loganStore.id,quantity_delta:-1,reason_code:"POS_SALE",reference_type:"sales_order",reference_id:saleOrder.id,actor_id:manager.id,created_at:"2026-11-30T19:00:00.000Z" },
    { id:"adjust-damage",item_id:streetBike.id,location_id:loganStore.id,quantity_delta:-2,reason_code:"DAMAGE",reference_type:"adjustment",actor_id:manager.id,created_at:"2026-11-30T18:00:00.000Z" },
    { id:"transfer-out",item_id:streetBike.id,location_id:loganWarehouse.id,quantity_delta:-5,reason_code:"LOCATION_TRANSFER",reference_type:"transfer",actor_id:manager.id,created_at:"2026-11-30T17:00:00.000Z" },
    { id:"transfer-in",item_id:streetBike.id,location_id:loganStore.id,quantity_delta:5,reason_code:"LOCATION_TRANSFER",reference_type:"transfer",actor_id:manager.id,created_at:"2026-11-30T17:00:00.000Z" },
  ];
  const workflow:WorkflowState = { tables,mutations:[] };
  const unexpected = await employee(page,undefined,workflow);
  await expect(page.getByText("demo data - figures are computed", { exact: false })).toHaveCount(0);
  await expect(page.getByRole("button", { name: /Overview: [1-9]\d* tasks/ })).toBeVisible();
  await page.getByRole("button", { name: /Overview: \d+ tasks/ }).click();
  await expect(page.getByRole("dialog", { name: "Overview · work queue" })).toBeVisible();
  await expect(page.getByRole("button", { name: /Prepare order/ })).toBeVisible();
  await page.getByRole("dialog").getByRole("button", { name: /^Close / }).click();
  await page.getByRole("button", { name: "Barcode labels", exact: true }).click();
  await page.getByRole("button", { name: "Print barcode labels", exact: true }).click();
  const labels = page.getByRole("dialog", { name: "Product barcode labels" });
  await expect(labels.getByLabel("Label use")).toHaveValue("pos");
  await expect(labels.getByRole("button", { name: "Print 41 labels", exact: true })).toBeVisible();
  await expect(labels.locator(".barcode-label svg")).toHaveCount(41);
  await expect(labels.getByRole("img", { name: "Barcode 200000000007", exact: true })).toHaveCount(0);
  await expect(labels.locator(".barcode-label svg rect").first()).toBeVisible();
  const checkbox = await labels.locator('.barcode-item-picker input[type="checkbox"]').first().boundingBox();
  expect(checkbox?.width).toBeLessThanOrEqual(20);
  expect(checkbox?.height).toBeLessThanOrEqual(20);
  await page.screenshot({ path: test.info().outputPath('mock-barcode-labels-desktop.png'), fullPage: true });
  await labels.getByLabel("Label use").selectOption("all");
  await expect(labels.getByRole("button", { name: "Print 48 labels", exact: true })).toBeVisible();
  await expect(labels.locator(".barcode-label svg")).toHaveCount(48);
  const historicalLabel = labels.locator('.barcode-label:has(svg[aria-label="Barcode 200000000007"])');
  await expect(historicalLabel).toContainText("Inventory only · not for POS");
  await labels.getByRole("button", { name: /^Close / }).click();
  await page.getByRole("button", { name: "Inventory", exact: true }).click();
  await expect(page.getByRole("heading", { name: "Inventory by item", exact: true })).toBeVisible();
  await page.screenshot({ path: test.info().outputPath("mock-inventory-collapsed.png") });
  const streetInventory = page.locator("details.inventory-item-card", { hasText: "Street Bike" });
  await expect(streetInventory.getByRole("heading", { name: "Street Bike", exact: true })).toHaveCount(1);
  await expect(streetInventory).toContainText("BIKE-STREET");
  const streetLocations = streetInventory.getByRole("table", { name: "Street Bike inventory by location", exact: true });
  await expect(streetLocations).not.toBeVisible();
  await streetInventory.locator("summary").click();
  await expect(streetInventory).toHaveAttribute("open", "");
  await expect(streetLocations).toBeVisible();
  await expect(streetLocations.getByRole("row")).toHaveCount(7);
  await expect(streetLocations.getByRole("row").filter({ hasText: "Logan Storefront" }).getByRole("cell")).toHaveText(["Logan Storefront", "26", "1", "25", "$13,260.00"]);
  const activityReport = streetInventory.getByRole("region", { name: "Street Bike inventory activity report", exact: true });
  await expect(activityReport.getByRole("heading", { name: "Inventory Activity Report", exact: true })).toBeVisible();
  await expect(activityReport.getByRole("columnheader",{name:"Activity",exact:true})).toHaveCount(0);
  await expect(activityReport.getByRole("columnheader",{name:"Reason code",exact:true})).toBeVisible();
  await expect(activityReport.getByRole("row").filter({ hasText: `O #${returnOrder.order_number} RETURN` })).toContainText("+1");
  const receiptRow=activityReport.getByRole("row").filter({ hasText: `PO #${purchase.po_number}` });await expect(receiptRow).toContainText("+12");await expect(receiptRow).toContainText("Logan Warehouse");await expect(receiptRow).toContainText("Fixture Manager");
  await expect(activityReport.getByRole("row").filter({ hasText: `O #${saleOrder.order_number}` }).filter({hasText:"-1"})).toBeVisible();
  await expect(activityReport.getByRole("row").filter({ hasText: "DAMAGE" })).toContainText("-2");
  await expect(activityReport.getByRole("row").filter({ hasText: "DAMAGE" })).toContainText("Fixture Manager");
  await expect(activityReport.getByRole("row").filter({ hasText: "TRANSFER" })).toContainText("Logan Warehouse → Logan Storefront");
  await expect(activityReport.getByRole("row").filter({ hasText: "TRANSFER" })).toContainText("5");
  await expect(activityReport.getByRole("row").filter({ hasText: "TRANSFER" })).toContainText("Fixture Manager");
  await streetInventory.getByRole("button", { name: "Manually adjust Street Bike", exact: true }).click();
  await streetInventory.getByLabel("Manual quantity change for Street Bike").fill("2");
  const manualPost=streetInventory.getByRole("button", { name: "Post confirmed manual adjustment", exact: true });
  await expect(manualPost).toBeDisabled();
  await streetInventory.getByRole("checkbox", { name: /I confirm this will change Street Bike/ }).check();
  await expect(manualPost).toBeEnabled();
  await manualPost.click();
  await expect(activityReport.getByRole("row").filter({ hasText: "MANUAL" })).toContainText("+2");
  await expect(activityReport.getByRole("row").filter({ hasText: "MANUAL" })).toContainText("Fixture Manager");
  await streetInventory.screenshot({ path: test.info().outputPath("mock-inventory-expanded.png") });
  await page.getByRole("button", { name: "Scan barcode", exact: true }).click();
  const scanner = page.getByRole("dialog", { name: "Scan inventory item" });
  await expect(scanner.getByRole("button", { name: "Start camera", exact: true })).toBeVisible();
  await expect(scanner.getByText("Camera is off", { exact: true })).toBeVisible();
  expect(await page.evaluate(() => (window as Window & { mockCameraCalls?: number }).mockCameraCalls)).toBe(0);
  await scanner.getByRole("button", { name: "Start camera", exact: true }).click();
  await expect(scanner.getByRole("alert")).toContainText("Camera permission was denied");
  expect(await page.evaluate(() => (window as Window & { mockCameraCalls?: number }).mockCameraCalls)).toBe(1);
  await scanner.getByLabel("Printed barcode or SKU").fill("PART-WHEEL-STREET");
  await scanner.getByRole("button", { name: "Use barcode" }).click();
  await expect(scanner).not.toBeVisible();
  await expect(page.getByText(/Street Wheel selected for inventory adjustment/)).toBeVisible();
  await page.getByRole("button", { name: "Reports", exact: true }).click();
  await expect(page.getByRole("heading", { name: "Know where the business stands." })).toBeVisible();
  await expect(page.getByText("Loading the operating records behind your reports…")).toHaveCount(0);
  await page.getByLabel("Report start date").fill("");
  await expect(page.getByRole("region", { name: "Management reports" }).getByRole("alert")).toContainText("Choose a valid start and end date.");
  await page.getByLabel("Report start date").fill("2026-01-01");
  await expect(page.locator(".report-kpis").getByText("Net revenue", { exact: true })).toBeVisible();
  await page.locator(".report-kpis").getByRole("button", { name: /^Net revenue:/ }).click();
  const drill = page.getByRole("dialog", { name: "Net revenue" });
  await expect(drill).toContainText("BEHIND THE NUMBER");
  await expect(drill.getByRole("columnheader", { name: "Amount in report" })).toBeVisible();
  await drill.getByRole("button", { name: "Close details" }).click();
  await expect(drill).toHaveCount(0);
  await expect(page.getByRole("heading", { name: "Key ratios for decisions" })).toBeVisible();
  await page.getByRole("button", { name: /^GMROI:/ }).click();
  const ratioDrill = page.getByRole("dialog", { name: "GMROI: gross margin return on inventory" });
  await expect(ratioDrill.getByRole("columnheader", { name: "GMROI (yearly)" })).toBeVisible();
  await ratioDrill.getByRole("button", { name: "Close details" }).click();
  await expect(page.getByRole("button", { name: "Print / Save PDF" })).toBeVisible();
  await expect(page.getByRole("columnheader", { name: "Prior period" })).toBeVisible();
  await page.getByRole("button", { name: "Inventory & replenishment", exact: true }).click();
  await expect(page.getByRole("heading", { name: "Inventory value by location" })).toBeVisible();
  await page.locator(".report-filter-panel").getByRole("combobox", { name: "Location", exact: true }).selectOption({ label: "Logan Warehouse" });
  await expect(page.locator(".report-location-bars")).toContainText("Logan Warehouse");
  await page.screenshot({ path: test.info().outputPath('mock-reports-desktop.png'), fullPage: true });
  await page.getByRole("button", { name: "Team access", exact: true }).click();
  await expect(page.getByRole("heading", { name: "Create an employee login" })).toBeVisible();
  await expect(page.getByLabel("Full name", { exact: true })).toBeVisible();
  await expect(page.getByRole("button", { name: "Create employee account", exact: true })).toBeEnabled();
  await page.screenshot({ path: test.info().outputPath('mock-manager-users-desktop.png'), fullPage: true });
  expect(errors).toEqual([]);
  expect(unexpected).toEqual([]);
});

test("a rendered label decodes through camera video into the exact POS item; historical labels cannot add a different model", async ({ page }) => {
  const unexpected = await employee(page);
  const item = data.items.find(row => row.sku === "PART-BAR-MOUNTAIN")!;
  await page.getByRole("button", { name: "Barcode labels", exact: true }).click();
  await page.getByRole("button", { name: "Print barcode labels", exact: true }).click();
  const labels = page.getByRole("dialog", { name: "Product barcode labels" });
  const svg = await labels.getByRole("img", { name: `Barcode ${item.barcode}`, exact: true }).evaluate(element => new XMLSerializer().serializeToString(element));
  await labels.getByRole("button", { name: /^Close / }).click();
  await page.getByRole("button", { name: "Point of sale", exact: true }).click();
  await page.getByRole("button", { name: "Scan with camera", exact: true }).click();
  const scanner = page.getByRole("dialog", { name: "Scan to add to sale" });
  await scanner.getByLabel("Printed barcode or SKU").fill("200000000007");
  await scanner.getByRole("button", { name: "Use barcode", exact: true }).click();
  await expect(scanner.getByRole("alert")).toContainText("Read 200000000007. Handlebar (PART-BAR) has an inventory-only label.");
  await expect(scanner.getByLabel("Printed barcode or SKU")).toHaveValue("200000000007");
  await expect(page.locator(".cart-row")).toHaveCount(0);
  await scanner.getByLabel("Printed barcode or SKU").fill("UNKNOWN-LABEL");
  await scanner.getByRole("button", { name: "Use barcode", exact: true }).click();
  await expect(scanner.getByRole("alert")).toContainText("Barcode UNKNOWN-LABEL is not in the loaded catalog");
  await expect(page.locator(".cart-row")).toHaveCount(0);

  // Feed the actual printed SVG through a local video stream and the real ZXing
  // decoder. This exercises the camera callback, without using physical hardware.
  await page.evaluate(async source => {
    const canvas = document.createElement("canvas"); canvas.width = 1280; canvas.height = 720;
    const context = canvas.getContext("2d")!;
    const picture = new Image(), url = URL.createObjectURL(new Blob([source], { type: "image/svg+xml" }));
    try { picture.src = url; await picture.decode(); } finally { URL.revokeObjectURL(url); }
    const draw = () => {
      context.fillStyle = "white"; context.fillRect(0, 0, canvas.width, canvas.height);
      context.drawImage(picture, (1280 - picture.width * 3) / 2, (720 - picture.height * 3) / 2, picture.width * 3, picture.height * 3);
    };
    draw();
    Object.defineProperty(navigator.mediaDevices, "getUserMedia", { configurable: true, value: async () => {
      const stream = canvas.captureStream(10);
      (window as Window & { barcodeTestStream?: MediaStream }).barcodeTestStream = stream;
      const timer = window.setInterval(draw, 100);
      stream.getVideoTracks()[0].addEventListener("ended", () => window.clearInterval(timer));
      return stream;
    } });
  }, svg);
  await scanner.getByRole("button", { name: "Start camera", exact: true }).click();
  await expect(scanner).not.toBeVisible();
  const cart = page.locator(".cart-row");
  await expect(cart).toHaveCount(1);
  await expect(cart).toContainText(String(item.name));
  await expect(cart.locator("b")).toHaveText("1");
  expect(await page.evaluate(() => (window as Window & { barcodeTestStream?: MediaStream }).barcodeTestStream?.getTracks().every(track => track.readyState === "ended"))).toBe(true);
  // A keyboard/USB scan of the same SKU increases the same line, without a sale.
  await page.getByLabel("Scan barcode", { exact: true }).fill(String(item.barcode));
  await page.getByLabel("Scan barcode", { exact: true }).press("Enter");
  await expect(cart).toHaveCount(1);
  await expect(cart.locator("b")).toHaveText("2");
  expect(unexpected).toEqual([]);
});

test('Receiving confirms each PO line before adding inventory and records the employee',async({page})=>{
  const tables=structuredClone(data),workflow:WorkflowState={tables,mutations:[]};
  const purchase=tables.purchase_orders[0],line=(purchase.purchase_order_lines as Row[])[0];
  const item=tables.items.find(row=>row.id===line.item_id)!;
  const before=Number(tables.inventory_by_location.find(row=>row.item_id===line.item_id&&row.location_id===purchase.location_id)!.on_hand);
  const unexpected=await employee(page,undefined,workflow);
  const receivingNav=page.getByRole('button',{name:/^Receiving(?::|$)/});
  await expect(receivingNav).toBeVisible();await receivingNav.click();
  await expect(page.getByRole('heading',{name:'Purchase order deliveries',exact:true})).toBeVisible();
  const card=page.locator('details.receiving-order',{hasText:`PO-${purchase.po_number}`});
  await expect(card).toContainText('Created by Fixture Manager');
  const receivedNow=card.getByLabel(`Received now for ${item.name}`);
  const post=card.getByRole('button',{name:'Post confirmed receipt',exact:true});
  await expect(post).toBeDisabled();await receivedNow.fill('3');await expect(post).toBeDisabled();
  await card.getByRole('checkbox',{name:'I confirm 3 units',exact:true}).check();await expect(post).toBeEnabled();
  await post.click();
  await expect(page.getByRole('status')).toContainText('1 confirmed item added to inventory.');
  expect(Number(tables.inventory_by_location.find(row=>row.item_id===line.item_id&&row.location_id===purchase.location_id)!.on_hand)).toBe(before+3);
  expect(Number(line.quantity_received)).toBe(3);expect(workflow.mutations).toEqual(['confirm_purchase_order_receipt']);
  await page.getByRole('button',{name:'Inventory',exact:true}).click();
  await page.getByLabel('Search current workspace').fill(String(item.sku));
  const inventoryCard=page.locator('details.inventory-item-card',{hasText:String(item.name)});await inventoryCard.locator('summary').click();
  const report=inventoryCard.getByRole('region',{name:`${item.name} inventory activity report`,exact:true});
  const receiptRow=report.getByRole('row').filter({hasText:`PO #${purchase.po_number}`});
  await expect(receiptRow).toContainText('+3');await expect(receiptRow).toContainText('Fixture Manager');
  expect(unexpected).toEqual([]);
});

test('receiving scans use the PO item, preserve stock until confirmation, and cannot overreceive',async({page})=>{
  const tables=structuredClone(data),workflow:WorkflowState={tables,mutations:[]};
  const purchase=tables.purchase_orders[0],lines=purchase.purchase_order_lines as Row[],line=lines[0];
  const item=tables.items.find(row=>row.id===line.item_id)!;
  const other=tables.items.find(row=>!lines.some(entry=>entry.item_id===row.id))!;
  const remaining=Number(line.quantity_ordered)-Number(line.quantity_received);
  const unexpected=await employee(page,undefined,workflow);
  await page.getByRole('button',{name:/^Receiving(?::|$)/}).click();
  const card=page.locator('details.receiving-order',{hasText:`PO-${purchase.po_number}`});
  const scanner=page.getByRole('dialog',{name:`Scan to receive · PO-${purchase.po_number}`});
  const scan=card.getByRole('button',{name:'Scan items for this PO',exact:true});
  await scan.click();
  await scanner.getByLabel('Printed barcode or SKU').fill(String(other.barcode));
  await scanner.getByRole('button',{name:'Use barcode',exact:true}).click();
  await expect(scanner.getByRole('alert')).toContainText(`is not on PO-${purchase.po_number}`);
  expect(workflow.mutations).toEqual([]);
  await scanner.getByLabel('Printed barcode or SKU').fill(String(item.barcode));
  await scanner.getByRole('button',{name:'Use barcode',exact:true}).click();
  await expect(scanner).not.toBeVisible();
  const received=card.getByLabel(`Received now for ${item.name}`),post=card.getByRole('button',{name:'Post confirmed receipt',exact:true});
  await expect(received).toHaveValue('1');
  await expect(card.getByRole('status')).toContainText('inventory has not changed');
  await expect(post).toBeDisabled();expect(workflow.mutations).toEqual([]);
  await card.getByRole('checkbox',{name:'I confirm 1 unit',exact:true}).check();
  await scan.click();await scanner.getByLabel('Printed barcode or SKU').fill(String(item.barcode));
  await scanner.getByRole('button',{name:'Use barcode',exact:true}).click();
  await expect(received).toHaveValue('2');await expect(post).toBeDisabled();
  await expect(card.getByRole('checkbox',{name:'I confirm 2 units',exact:true})).not.toBeChecked();
  await received.fill(String(remaining));await scan.click();
  await scanner.getByLabel('Printed barcode or SKU').fill(String(item.barcode));
  await scanner.getByRole('button',{name:'Use barcode',exact:true}).click();
  await expect(scanner.getByRole('alert')).toContainText('already in this receipt or were previously received');
  await expect(received).toHaveValue(String(remaining));expect(workflow.mutations).toEqual([]);
  await scanner.getByRole('button',{name:/^Close /}).click();
  await received.fill('2');await card.getByRole('checkbox',{name:'I confirm 2 units',exact:true}).check();
  await post.click();await expect(post).toBeDisabled();
  expect(workflow.mutations).toEqual(['confirm_purchase_order_receipt']);
  expect(unexpected).toEqual([]);
});

test('receiving rejects changed quantities and preserves a failed draft and its retry ID',async({page})=>{
  const tables=structuredClone(data),workflow:WorkflowState={tables,mutations:[],requests:[],failReceipt:true};
  const purchase=tables.purchase_orders[0],line=(purchase.purchase_order_lines as Row[])[0],item=tables.items.find(row=>row.id===line.item_id)!;
  const remaining=Number(line.quantity_ordered)-Number(line.quantity_received);
  const unexpected=await employee(page,undefined,workflow);await page.getByRole('button',{name:/^Receiving(?::|$)/}).click();
  const card=page.locator('details.receiving-order',{hasText:`PO-${purchase.po_number}`}),input=card.getByLabel(`Received now for ${item.name}`),post=card.getByRole('button',{name:'Post confirmed receipt',exact:true});
  await input.fill(String(remaining+1));await expect(post).toBeDisabled();await expect(card.getByRole('alert')).toContainText(`Only ${remaining} units`);
  await input.fill('1.5');await expect(post).toBeDisabled();await expect(input).toHaveValue('1.5');await expect(card.getByRole('alert')).toContainText('whole number');
  await input.fill('2');await card.getByRole('checkbox',{name:'I confirm 2 units',exact:true}).check();await post.click();
  await expect(page.locator('.notice.banner')).toContainText('Receipt is temporarily blocked');
  await expect(input).toHaveValue('2');await expect(card.getByRole('checkbox',{name:'I confirm 2 units',exact:true})).toBeChecked();
  workflow.failReceipt=false;await post.click();await expect(input).toHaveValue('');
  const calls=workflow.requests!.filter(call=>call.name==='confirm_purchase_order_receipt');
  expect(calls).toHaveLength(2);expect(calls[0].body.p_request_id).toBe(calls[1].body.p_request_id);
  expect(Number(line.quantity_received)).toBe(2);expect(unexpected).toEqual([]);
});

test('receiving recovers a committed batch when the response was lost',async({page})=>{
  const tables=structuredClone(data),workflow:WorkflowState={tables,mutations:[],lostReceiptReply:true};
  const purchase=tables.purchase_orders[0],line=(purchase.purchase_order_lines as Row[])[0],item=tables.items.find(row=>row.id===line.item_id)!;
  const unexpected=await employee(page,undefined,workflow);await page.getByRole('button',{name:/^Receiving(?::|$)/}).click();
  const card=page.locator('details.receiving-order',{hasText:`PO-${purchase.po_number}`});
  await card.getByLabel(`Received now for ${item.name}`).fill('2');await card.getByRole('checkbox',{name:'I confirm 2 units',exact:true}).check();await card.getByRole('button',{name:'Post confirmed receipt',exact:true}).click();
  await expect(page.locator('.notice.banner')).toContainText('1 confirmed item added to inventory');
  await expect(card.getByLabel(`Received now for ${item.name}`)).toHaveValue('');
  expect(Number(line.quantity_received)).toBe(2);expect(tables.purchase_receipt_batches).toHaveLength(1);expect(unexpected).toEqual([]);
});

test('purchase drafts accept multiple parts and quoted costs and survive a failed submission',async({page})=>{
  const tables=structuredClone(data),workflow:WorkflowState={tables,mutations:[],requests:[],failPurchase:true};
  const parts=tables.items.filter(row=>row.compatible_bike_id).slice(0,2);
  const unexpected=await employee(page,undefined,workflow);await page.getByRole('button',{name:'Purchasing',exact:true}).click();
  const form=page.locator('.purchase-order-form');
  await form.getByLabel('PO part for line 1').selectOption(String(parts[0].id));await form.getByLabel('PO quantity for line 1').fill('3');await form.getByLabel('PO unit cost for line 1').fill('6.25');
  await form.getByRole('button',{name:'Add another part',exact:true}).click();await form.getByLabel('PO part for line 2').selectOption(String(parts[1].id));await form.getByLabel('PO quantity for line 2').fill('2');await form.getByLabel('PO unit cost for line 2').fill('1.10');
  await expect(form).toContainText('PO total: $20.95');await form.getByRole('button',{name:'Create purchase order',exact:true}).click();
  await expect(page.locator('.notice.banner')).toContainText('Supplier order could not be confirmed');await expect(form.getByLabel('PO quantity for line 1')).toHaveValue('3');
  workflow.failPurchase=false;await form.getByRole('button',{name:'Create purchase order',exact:true}).click();
  await expect(page.getByRole('dialog')).toBeVisible();await page.getByRole('dialog').getByRole('button',{name:/^Close /}).click();
  await expect(form.getByLabel('PO part for line 1')).toHaveValue('');
  const calls=workflow.requests!.filter(call=>call.name==='create_purchase_order');expect(calls).toHaveLength(2);expect(calls[0].body.p_request_id).toBe(calls[1].body.p_request_id);
  expect((calls[1].body.p_lines as Row[]).map(row=>[row.quantity,row.unit_cost])).toEqual([[3,6.25],[2,1.1]]);expect(Number(tables.purchase_orders[0].amount)).toBe(20.95);
  await form.screenshot({path:test.info().outputPath('purchase-draft.png')});expect(unexpected).toEqual([]);
});

test('MRP can still purchase a historical part needed by an older saved recipe',async({page})=>{
  const tables=structuredClone(data),workflow:WorkflowState={tables,mutations:[]};const part=tables.items.find(row=>row.sku==='PART-FRAME')!,warehouse=tables.locations.find(row=>row.name==='Logan Warehouse')!;
  tables.mrp_four_weeks=[{location_id:warehouse.id,location_name:warehouse.name,component_item_id:part.id,component_item:part.name,parent_item:'Older saved recipe',requirement_date:'2026-12-01',gross_requirement:3,on_hand:0,open_purchase_quantity:0,suggested_order_quantity:3,order_by_date:'2026-11-24'}];
  const unexpected=await employee(page,undefined,workflow);await page.getByRole('button',{name:'MRP',exact:true}).click();await page.getByRole('button',{name:'Prepare purchase order',exact:true}).click();
  const form=page.locator('.purchase-order-form');await expect(form.getByLabel('PO part for line 1')).toHaveValue(String(part.id));await expect(form.getByLabel('PO quantity for line 1')).toHaveValue('3');await expect(form).toContainText('older saved recipe');expect(unexpected).toEqual([]);
});

test('supplier payment acknowledgement uses the saved balance rather than reporting a false failure',async({page})=>{
  const tables=structuredClone(data),workflow:WorkflowState={tables,mutations:[]};const purchase=tables.purchase_orders[0];
  const unexpected=await employee(page,undefined,workflow);await page.getByRole('button',{name:'Purchasing',exact:true}).click();
  await page.getByText('Supplier settings, payments & performance',{exact:true}).click();await page.getByText('Supplier payments & outstanding purchase orders',{exact:true}).click();
  const controls=page.getByRole('region',{name:'Purchasing settings and supplier payments'});
  await controls.getByRole('combobox',{name:'Purchase order',exact:true}).selectOption(String(purchase.id));await controls.getByLabel('Amount',{exact:true}).fill('10');await controls.getByLabel('Payment reference',{exact:true}).fill('AUDIT-UI-PAYMENT');
  await controls.getByRole('button',{name:/Record.*payment/i}).click();
  await expect(controls.getByRole('status')).toContainText('Supplier payment recorded');await expect(controls.getByRole('status')).toContainText(new Intl.NumberFormat('en-US',{style:'currency',currency:'USD'}).format(Number(purchase.amount)-10));
  await expect(controls.getByRole('alert')).toHaveCount(0);expect(workflow.mutations).toEqual(['record_supplier_payment']);expect(unexpected).toEqual([]);
});

test('production output belongs to one work order and accounts for all started units',async({page})=>{
  const tables=structuredClone(data),workflow:WorkflowState={tables,mutations:[],requests:[]};const first=tables.production_orders[0];
  Object.assign(first,{status:'in_progress',quantity_reworked:0,scheduled_finish_at:'2026-12-03T20:00:00Z',is_demo_history:false});
  tables.production_orders.push({...first,id:'94000000-0000-0000-0000-000000000001',work_number:2,quantity_started:5});
  const unexpected=await employee(page,undefined,workflow);await page.getByRole('button',{name:'Production',exact:true}).click();
  await page.getByText(`Record result for WO-${first.work_number}`,{exact:true}).click();await page.getByText('Record result for WO-2',{exact:true}).click();
  const good=page.getByLabel(`Good units for WO-${first.work_number}`),post=page.getByRole('button',{name:`Complete WO-${first.work_number}`,exact:true});
  await expect(good).toHaveValue(String(first.quantity_started));await expect(page.getByLabel('Good units for WO-2')).toHaveValue('5');
  await good.fill('0.5');await expect(post).toBeDisabled();await good.fill('0');await expect(post).toBeDisabled();await page.getByLabel(`Quality reason code for WO-${first.work_number}`).selectOption('FAILED_INSPECTION');await page.getByLabel(`Quality details for WO-${first.work_number}`).fill('Frame failed inspection');await post.click();
  await expect(page.getByLabel('Good units for WO-2')).toHaveValue('5');
  const call=workflow.requests!.find(call=>call.name==='complete_production_order')!;expect(call.body.p_good).toBe(0);expect(call.body.p_scrapped).toBe(Number(first.quantity_started));expect(call.body.p_reworked).toBe(0);expect(call.body.p_quality_reason_code).toBe('FAILED_INSPECTION');expect(unexpected).toEqual([]);
});

test('employees start the work-order clock and share production notes',async({page})=>{
  const tables=structuredClone(data),workflow:WorkflowState={tables,mutations:[],requests:[]},work=tables.production_orders[0];
  Object.assign(work,{status:'released',started_at:null,quantity_reworked:0,scheduled_finish_at:'2026-12-03T20:00:00Z',is_demo_history:false});tables.production_order_notes=[];
  const unexpected=await employee(page,undefined,workflow);await page.getByRole('button',{name:'Production',exact:true}).click();
  const card=page.getByRole('article',{name:`Work order WO-${work.work_number}`});await expect(card).toContainText('Awaiting employee start');
  await card.getByRole('button',{name:`Start WO-${work.work_number}`}).click();await expect(card).toContainText('Open elapsed time');
  await card.getByText('Employee notes',{exact:true}).click();
  await card.getByLabel('Add a shared note').fill('Brake inspection assigned to the afternoon shift.');await card.getByRole('button',{name:'Add note'}).click();
  await expect(card).toContainText('Brake inspection assigned to the afternoon shift.');await expect(card).toContainText('Fixture Manager');
  expect(workflow.mutations).toEqual(['start_production_order','add_production_order_note']);expect(unexpected).toEqual([]);
});

test("component-details failure does not hide available retail parts", async ({ page }) => {
  const unexpected=await setup(page,false);
  await page.route('**/rest/v1/bom_lines?*',route=>route.request().method()==='OPTIONS'?route.fallback():route.fulfill({status:500,headers:{'content-type':'application/json','access-control-allow-origin':'*'},body:JSON.stringify({code:'25P02',message:'current transaction is aborted, commands ignored until end of transaction block'})}));
  await page.goto('/GSCM401ERP/');
  const parts=page.locator('#parts');
  await expect(parts.locator('.retail-product')).toHaveCount(8);
  await parts.getByLabel('Part category').selectOption('SEAT');
  await parts.getByRole('button',{name:'View Saddle',exact:true}).click();
  await page.getByLabel('Choose bike fit').selectOption(String(data.items.find(item=>item.sku==='BIKE-KIDS')!.id));
  await expect(page.getByRole('dialog')).toContainText('available in Logan');
  await expect(page.getByRole('dialog')).toContainText('Bike component details are temporarily unavailable.');
  await expect(page.getByRole('dialog').getByRole('button',{name:'Add to bag',exact:true})).toBeEnabled();
  expect(unexpected).toEqual([]);
});

test("a temporary catalog database error recovers without reloading the shop", async ({page})=>{
  const unexpected=await setup(page,false);let requests=0;
  await page.route('**/rest/v1/items?*',async route=>{
    if(route.request().method()==='OPTIONS')return route.fallback();
    requests++;
    if(requests===1)return route.fulfill({status:500,headers:{'content-type':'application/json','access-control-allow-origin':'*'},body:JSON.stringify({code:'25P02',message:'current transaction is aborted'})});
    return route.fallback();
  });
  await page.goto('/GSCM401ERP/');
  await expect(page.locator('#parts .retail-product')).toHaveCount(8);
  expect(requests).toBeGreaterThanOrEqual(2);
  await expect(page.locator('#parts').getByText('Parts availability could not be loaded.')).toHaveCount(0);
  expect(unexpected).toEqual([]);
});

test("signed-out shoppers recover inventory availability on returning to the page",async({page})=>{
  const unexpected=await setup(page,false);let unavailable=true;
  await page.route('**/rest/v1/inventory?*',route=>route.request().method()!=='OPTIONS'&&unavailable?route.fulfill({status:500,headers:{'content-type':'application/json','access-control-allow-origin':'*'},body:JSON.stringify({code:'25P02',message:'current transaction is aborted'})}):route.fallback());
  await page.goto('/GSCM401ERP/');
  await expect(page.locator('.store-stock-note')).toContainText('Pickup availability is temporarily unavailable.');
  await expect(page.locator('#parts .retail-product')).toHaveCount(8);
  unavailable=false;
  await page.evaluate(()=>window.dispatchEvent(new Event('focus')));
  await expect(page.locator('#parts .retail-product')).toHaveCount(8);
  await page.locator('#parts').getByLabel('Part category').selectOption('SEAT');
  await page.getByRole('button',{name:'View Saddle',exact:true}).click();
  await page.getByLabel('Choose bike fit').selectOption(String(data.items.find(item=>item.sku==='BIKE-KIDS')!.id));
  await expect(page.getByRole('dialog')).toContainText('available in Logan');
  expect(unexpected).toEqual([]);
});

test("an inventory outage preserves the bag and blocks checkout until stock is confirmed",async({page})=>{
  const unexpected=await setup(page,false);let unavailable=false;
  await page.route('**/rest/v1/inventory?*',route=>route.request().method()!=='OPTIONS'&&unavailable?route.fulfill({status:500,headers:{'content-type':'application/json','access-control-allow-origin':'*'},body:JSON.stringify({code:'25P02',message:'current transaction is aborted'})}):route.fallback());
  await page.goto('/GSCM401ERP/');
  await page.locator('#parts').getByLabel('Part category').selectOption('SEAT');
  await page.getByRole('button',{name:'View Saddle',exact:true}).click();
  await page.getByLabel('Choose bike fit').selectOption(String(data.items.find(item=>item.sku==='BIKE-KIDS')!.id));
  await page.getByRole('dialog').getByRole('button',{name:'Add to bag',exact:true}).click();
  const bag=page.getByRole('dialog',{name:'Your bag',exact:true});
  await expect(bag.getByRole('button',{name:'Sign in to checkout',exact:true})).toBeEnabled();
  unavailable=true;
  await page.evaluate(()=>window.dispatchEvent(new Event('focus')));
  await expect(bag.getByRole('button',{name:'Sign in to checkout',exact:true})).toBeDisabled();
  await expect(bag).toContainText('Youth Comfort Saddle');
  await expect(bag).toContainText('Availability needs confirmation');
  await expect(bag).not.toContainText('Out of stock');
  await expect(bag.getByRole('button',{name:'Continue shopping',exact:true})).toBeVisible();
  unavailable=false;
  await page.evaluate(()=>window.dispatchEvent(new Event('focus')));
  await expect(bag.getByRole('button',{name:'Sign in to checkout',exact:true})).toBeEnabled();
  await expect(bag.locator('.retail-cart-item')).toHaveCount(1);
  expect(unexpected).toEqual([]);
});

test('out-of-stock parts name the item and offer a store with confirmed warehouse stock',async({page})=>{
  const tables=structuredClone(data),part=tables.items.find(row=>row.sku==='PART-SEAT-KIDS')!;
  const provoWarehouse=tables.locations.find(row=>row.city==='Provo'&&row.location_type==='warehouse')!;
  const provoStore=tables.locations.find(row=>row.city==='Provo'&&row.location_type==='storefront')!;
  for(const row of tables.inventory.filter(row=>row.item_id===part.id)){row.on_hand=row.location_id===provoWarehouse.id?5:0;row.reserved=row.location_id===provoWarehouse.id?1:0;}
  const unexpected=await setup(page,false,undefined,{tables,mutations:[]});
  await page.goto('/GSCM401ERP/');
  await page.locator('#parts').getByLabel('Part category').selectOption('SEAT');
  await page.getByRole('button',{name:'View Saddle',exact:true}).click();
  await page.getByLabel('Choose bike fit').selectOption(String(tables.items.find(row=>row.sku==='BIKE-KIDS')!.id));
  const detail=page.getByRole('dialog'),options=detail.getByRole('region',{name:'Product pickup options'});
  await expect(options).toContainText('Youth Comfort Saddle');
  await expect(options).toContainText('Out of stock in Logan');
  await expect(detail.getByRole('button',{name:'Add as backorder',exact:true})).toBeEnabled();
  await page.setViewportSize({width:720,height:1000});
  expect(await page.evaluate(()=>document.documentElement.scrollWidth<=window.innerWidth+1)).toBe(true);
  await page.screenshot({path:test.info().outputPath('customer-part-stock-options.png'),fullPage:true});
  await options.getByRole('button',{name:'Pick up in Provo',exact:true}).click();
  await expect(detail).toContainText('4 available in Provo');
  await detail.getByRole('button',{name:'Add to bag',exact:true}).click();
  await expect(page.getByRole('dialog',{name:'Your bag',exact:true}).getByLabel('Pickup store')).toHaveValue(String(provoStore.id));
  expect(unexpected).toEqual([]);
});

test('bag pickup choices cover all quantities and continuing shopping preserves every item',async({page})=>{
  const tables=structuredClone(data),bike=tables.items.find(row=>row.sku==='BIKE-STREET')!,part=tables.items.find(row=>row.sku==='PART-SEAT-KIDS')!;
  const logan=tables.locations.find(row=>row.city==='Logan'&&row.location_type==='storefront')!,provo=tables.locations.find(row=>row.city==='Provo'&&row.location_type==='storefront')!;
  for(const row of tables.inventory.filter(row=>row.item_id===bike.id)){const location=tables.locations.find(location=>location.id===row.location_id)!;row.on_hand=location.location_type==='storefront'?(location.city==='Provo'?3:1):0;row.reserved=0;}
  for(const row of tables.inventory.filter(row=>row.item_id===part.id)){const location=tables.locations.find(location=>location.id===row.location_id)!;row.on_hand=location.location_type==='warehouse'?(location.city==='Logan'?0:3):0;row.reserved=0;}
  const unexpected=await setup(page,false,undefined,{tables,mutations:[]});
  await page.addInitScript(cart=>localStorage.setItem('wcw-cart',JSON.stringify(cart)),{[String(bike.id)]:2,[String(part.id)]:1});
  await page.goto('/GSCM401ERP/');
  await page.getByRole('button',{name:'Shopping bag, 3 items',exact:true}).click();
  const bag=page.getByRole('dialog',{name:'Your bag',exact:true});
  await expect(bag.getByLabel('Pickup store')).toHaveValue(String(logan.id));
  const options=bag.getByRole('region',{name:'Your bag pickup options'});
  await expect(options).toContainText('Street Bike');
  await expect(options).toContainText('Youth Comfort Saddle');
  await expect(options.getByRole('button',{name:'Pick up in Provo',exact:true})).toBeVisible();
  await expect(options.getByRole('button',{name:'Pick up in Salt Lake City',exact:true})).toHaveCount(0);
  await page.screenshot({path:test.info().outputPath('customer-bag-stock-options.png'),fullPage:true});
  await options.getByRole('button',{name:'Continue shopping',exact:true}).click();
  await expect(bag).toHaveCount(0);
  await page.getByRole('button',{name:'Shopping bag, 3 items',exact:true}).click();
  await bag.getByRole('button',{name:'Pick up in Provo',exact:true}).click();
  await expect(bag.getByLabel('Pickup store')).toHaveValue(String(provo.id));
  await expect(bag.getByRole('region',{name:'Your bag pickup options'})).toHaveCount(0);
  await expect(bag.locator('.retail-cart-item')).toHaveCount(2);
  await expect(bag.getByRole('button',{name:'Sign in to checkout',exact:true})).toBeEnabled();
  expect(unexpected).toEqual([]);
});

test("customer chooses compatible parts and sees the stored paid order journey", async ({ page }) => {
  const unexpected = await setup(page);
  await page.goto("/GSCM401ERP/");
  const parts = page.locator("#parts");
  await expect(parts.locator(".retail-product")).toHaveCount(8); // Seven part families plus one explicitly generic fixture cable.
  await parts.getByLabel("Part category").selectOption("SEAT");
  await expect(parts.locator(".retail-product")).toHaveCount(1);
  await parts.getByRole("button", { name: "View Saddle", exact: true }).click();
  await expect(page.getByRole("dialog", { name: "Saddle", exact: true }).getByRole("button", { name: "Choose bike fit first" })).toBeDisabled();
  const kids=data.items.find(item=>item.sku==='BIKE-KIDS')!;
  const mountain=data.items.find(item=>item.sku==='BIKE-MOUNTAIN')!;
  await page.getByLabel("Choose bike fit").selectOption(String(kids.id));
  await expect(page.getByRole("dialog", { name: "Youth Comfort Saddle", exact: true }).locator('.detail-price')).toHaveText('$10.08');
  await page.getByRole("dialog").getByRole("button", { name: "Add to bag", exact: true }).click();
  let bag=page.getByRole('dialog',{name:'Your bag',exact:true});
  await expect(bag).toContainText('Youth Comfort Saddle');
  await expect(bag).toContainText('Fits Kids Bike');
  await bag.getByRole('button',{name:/^Close /}).click();
  await parts.getByRole("button", { name: "View Saddle", exact: true }).click();
  await expect(page.getByLabel("Choose bike fit")).toHaveValue('');
  await expect(page.getByRole("button", { name: "Choose bike fit first" })).toBeDisabled();
  await page.getByLabel("Choose bike fit").selectOption(String(mountain.id));
  await expect(page.getByRole("dialog", { name: "Trail Support Saddle", exact: true }).locator('.detail-price')).toHaveText('$46.46');
  await page.screenshot({ path: test.info().outputPath('mock-storefront-fit-desktop.png'), fullPage: true });
  await page.getByRole("dialog").getByRole("button", { name: "Add to bag", exact: true }).click();
  bag=page.getByRole('dialog',{name:'Your bag',exact:true});
  await expect(bag.locator('.retail-cart-item')).toHaveCount(2);
  await expect(bag).toContainText('Trail Support Saddle');
  await expect(bag).toContainText('Fits Mountain Bike');
  const saved=await page.evaluate(()=>JSON.parse(localStorage.getItem('wcw-cart')??'{}'));
  expect(Object.keys(saved).sort()).toEqual(data.items.filter(item=>['PART-SEAT-KIDS','PART-SEAT-MOUNTAIN'].includes(String(item.sku))).map(item=>String(item.id)).sort());
  await bag.getByRole('button',{name:/^Close /}).click();
  await page.getByRole("button", { name: "My account and orders", exact: true }).click();
  const account = page.getByRole("dialog", { name: "My account & orders" });
  await expect(account.getByText(`Order ${fixture.customerOrderNumber}`, { exact: true })).toBeVisible();
  await expect(account.locator(".customer-order").first()).toHaveAttribute("open", "");
  await expect(account.getByRole("region", { name: `Order ${fixture.customerOrderNumber} fulfillment progress` })).toBeVisible();
  await expect(account.getByRole("list", { name: "Order milestones" })).toBeVisible();
  await expect(account.getByText("Transfer to the Logan pickup store recorded", { exact: true })).toBeVisible();
  await page.screenshot({ path: test.info().outputPath('mock-customer-tracking-desktop.png'), fullPage: true });
  expect(unexpected).toEqual([]);
});

test('customer account leaves an unfinished cashier payment under employee control',async({page})=>{
  const tables=structuredClone(data),workflow:WorkflowState={tables,mutations:[]};
  const order=tables.sales_orders.find(row=>row.id===fixture.customerOrderId)!,customer=tables.customers.find(row=>row.user_id===manager.id)!;
  Object.assign(order,{customer_id:customer.id,status:'placed',payment_status:'unpaid',checkout_channel:'pos',checkout_request_id:'95000000-0000-0000-0000-000000000001',stripe_checkout_session_id:'cs_test_employee',requested_at:new Date().toISOString()});
  const unexpected=await setup(page,true,undefined,workflow);await page.goto('/GSCM401ERP/');await page.getByRole('button',{name:'My account and orders',exact:true}).click();
  const card=page.locator('details.customer-order',{hasText:`Order ${fixture.customerOrderNumber}`});
  await expect(card).toBeVisible();if(!await card.evaluate(element=>(element as HTMLDetailsElement).open))await card.locator('summary').click();
  await expect(card).toContainText('This payment is managed by an employee at the store');
  await expect(card.getByRole('button',{name:'Resume secure checkout'})).toHaveCount(0);await expect(card.getByRole('button',{name:'Cancel unpaid order'})).toHaveCount(0);
  expect(workflow.mutations).toEqual([]);expect(unexpected).toEqual([]);
});

test('POS shows the same discount and tax cents that its saved receipt will use',async({page})=>{
  const tables=structuredClone(data),workflow:WorkflowState={tables,mutations:[]};
  const bike=tables.items.find(row=>row.sku==='BIKE-STREET')!,bar=tables.items.find(row=>row.sku==='PART-BAR-MOUNTAIN')!,location=tables.locations.find(row=>row.name==='Logan Storefront')!;
  bike.sale_price=899;bar.sale_price=79.35;location.tax_rate=.073;
  const unexpected=await employee(page,undefined,workflow);await page.getByRole('button',{name:'Point of sale',exact:true}).click();
  await page.getByRole('combobox',{name:'Storefront',exact:true}).selectOption(String(location.id));
  await page.locator('.product-card').filter({hasText:'BIKE-STREET'}).click();await page.locator('.product-card').filter({hasText:'PART-BAR-MOUNTAIN'}).click();await page.getByLabel('Discount code',{exact:true}).fill(' wrightiscool ');
  await expect(page.locator('.totals strong')).toHaveText(['$978.35','−$146.75','$60.71','$892.31']);expect(unexpected).toEqual([]);
});

test("employee and customer layouts remain usable at 720px", async ({ page }) => {
  await page.setViewportSize({ width: 720, height: 1000 });
  await employee(page);
  await expect(page.getByRole("button", { name: "Sales orders", exact: true })).toBeVisible();
  await page.getByRole('button',{name:'Purchasing',exact:true}).click();await expect(page.locator('body')).toHaveJSProperty('scrollWidth',720);
  await page.getByRole('button',{name:'Production',exact:true}).click();await expect(page.locator('body')).toHaveJSProperty('scrollWidth',720);
  await page.screenshot({ path: test.info().outputPath('mock-employee-720.png'), fullPage: true });
  await page.goto("/GSCM401ERP/");
  await expect(page.getByRole("button", { name: "My account and orders" })).toBeVisible();
  await expect(page.locator("body")).toHaveJSProperty("scrollWidth", 720);
  await page.screenshot({ path: test.info().outputPath('mock-storefront-720.png'), fullPage: true });
});


test("POS opens one Stripe checkout and displays a paid receipt only after server verification", async ({ page }) => {
  const pos:PosMock = { calls: 0,actions:[] };
  const unexpected = await employee(page, pos);
  await page.route('https://checkout.stripe.com/c/pay/cs_test_posmock',route=>route.fulfill({contentType:'text/html',body:'<h1>Local Stripe checkout fixture</h1>'}));
  await page.getByRole("button", { name: "Point of sale", exact: true }).click();
  await page.locator(".product-card").filter({ hasText: "PART-WHEEL-STREET" }).click();
  await page.locator(".product-card").filter({ hasText: "PART-WHEEL-STREET" }).click();
  await page.locator(".product-card").filter({ hasText: "BIKE-STREET" }).click();
  const submit = page.getByRole("button", { name: "Pay with Stripe (test)", exact: true });
  await expect(submit).toBeEnabled();
  await expect(page.locator('.pos-receipt')).toHaveCount(0);
  // Same-turn events exercise the synchronous gate before the function returns.
  await submit.evaluate((button) => {
    button.dispatchEvent(new MouseEvent("click", { bubbles: true }));
    button.dispatchEvent(new MouseEvent("click", { bubbles: true }));
  });
  await expect(page).toHaveURL('https://checkout.stripe.com/c/pay/cs_test_posmock');
  expect(pos.calls).toBe(1);expect(pos.actions).toEqual(['create']);
  await page.goto('/GSCM401ERP/employee/?pos_checkout=success&session_id=cs_test_posmock');
  await expect(page.getByRole("heading", { name: `Receipt · Order ${fixture.customerOrderNumber}`, exact: true })).toBeVisible();
  await expect(page.locator(".pos-receipt")).toContainText("Paid");
  await expect(page.locator('.cart-row')).toHaveCount(0);
  expect(pos.actions).toEqual(['create','verify']);
  expect(unexpected).toEqual([]);
  await page.locator(".pos-receipt").screenshot({ path: test.info().outputPath('mock-pos-receipt.png') });
});

test('a success URL cannot complete an unpaid POS payment; cancellation restores its cart',async({page})=>{
  const pos:PosMock={calls:0,verifyPaid:false,actions:[]};const unexpected=await employee(page,pos);
  await page.route('https://checkout.stripe.com/c/pay/cs_test_posmock',route=>route.fulfill({contentType:'text/html',body:'<h1>Local Stripe checkout fixture</h1>'}));
  await page.getByRole('button',{name:'Point of sale',exact:true}).click();
  await page.locator('.product-card').filter({hasText:'PART-WHEEL-STREET'}).click();
  await page.getByRole('button',{name:'Pay with Stripe (test)',exact:true}).click();
  await expect(page).toHaveURL('https://checkout.stripe.com/c/pay/cs_test_posmock');
  await page.goto('/GSCM401ERP/employee/?pos_checkout=success&session_id=cs_test_posmock');
  await expect(page.locator('.pos-payment .notice[role="status"]')).toContainText('Payment is not complete');
  await expect(page.locator('.pos-receipt')).toHaveCount(0);
  await expect(page.getByRole('heading',{name:'Unfinished POS payments',exact:true})).toBeVisible();
  await page.getByRole('button',{name:'Cancel payment',exact:true}).click();
  await expect(page.locator('.pos-payment .notice[role="status"]')).toContainText('stock hold was released');
  await expect(page.getByRole('heading',{name:'Unfinished POS payments',exact:true})).toHaveCount(0);
  await expect(page.locator('.cart-row')).toContainText('Street Wheel');
  await expect(page.locator('.pos-receipt')).toHaveCount(0);
  expect(pos.actions).toEqual(['create','verify','cancel']);expect(unexpected).toEqual([]);
});

test('a POS provider failure preserves the cart and cannot fall back to recording a paid sale',async({page})=>{
  const pos:PosMock={calls:0,failCreate:true,actions:[]};const unexpected=await employee(page,pos);
  await page.getByRole('button',{name:'Point of sale',exact:true}).click();
  await page.locator('.product-card').filter({hasText:'PART-WHEEL-STREET'}).click();
  await page.getByRole('button',{name:'Pay with Stripe (test)',exact:true}).click();
  await expect(page.locator('.pos-payment .notice[role="status"]')).toContainText('Stripe is temporarily unavailable');
  await expect(page.locator('.cart-row')).toHaveCount(1);await expect(page.locator('.pos-receipt')).toHaveCount(0);
  await expect(page.getByRole('button',{name:'Complete sale',exact:true})).toHaveCount(0);
  expect(pos.actions).toEqual(['create']);expect(unexpected).toEqual([]);
});

test('PO documents download without claiming delivery; explicit sending confirmation is stored',async({page})=>{
  const workflow:WorkflowState={tables:structuredClone(data),mutations:[],dispatchMissing:true};workflow.tables.purchase_order_dispatches=[];
  const unexpected=await setup(page,true,undefined,workflow);
  await page.goto('/GSCM401ERP/employee/');
  await page.getByRole('button',{name:'Purchasing',exact:true}).click();
  await page.getByRole('button',{name:'View / send PO',exact:true}).first().click();
  const dialog=page.getByRole('dialog',{name:'PO-1 · document & sending',exact:true});
  await expect(dialog).toBeVisible();
  await expect(page.frameLocator('iframe[title="PO-1 preview"]').getByText('Total $2,400.00',{exact:true})).toBeVisible();
  await expect(dialog.getByRole('button',{name:'Record confirmed sending',exact:true})).toBeDisabled();
  const downloadEvent=page.waitForEvent('download');await dialog.getByRole('button',{name:'Download PO document',exact:true}).click();
  const download=await downloadEvent;expect(download.suggestedFilename()).toBe('Wasatch-PO-1.html');
  await download.saveAs(test.info().outputPath('mock-purchase-order.html'));
  expect(workflow.mutations).toEqual([]);expect(workflow.tables.purchase_order_dispatches).toEqual([]);
  await expect(dialog.getByText('No confirmed sending has been recorded.',{exact:false})).toBeVisible();
  await expect(dialog.getByText('Documents and email drafts are available.',{exact:false})).toBeVisible();
  workflow.dispatchMissing=false;await dialog.getByRole('button',{name:'Refresh sending history',exact:true}).click();
  await expect(dialog.getByText('Documents and email drafts are available.',{exact:false})).toHaveCount(0);
  await dialog.getByLabel('Recipient email / contact').fill('fixture.supplier@example.test');
  await dialog.getByLabel('Sending reference',{exact:true}).fill('LOCAL FIXTURE ONLY — no message sent');
  await dialog.getByLabel('I sent this purchase order to the recipient above.').check();
  await dialog.getByRole('button',{name:'Record confirmed sending',exact:true}).click();
  await expect(dialog.locator('.po-dispatch-history')).toContainText('fixture.supplier@example.test');
  expect(workflow.mutations).toEqual(['record_purchase_order_dispatch']);
  expect(workflow.tables.purchase_order_dispatches).toHaveLength(1);
  await page.screenshot({path:test.info().outputPath('mock-po-document-sending.png'),fullPage:true});
  expect(unexpected).toEqual([]);
});

test('employee handoffs remain visible and a customer journey refreshes through every stage without Realtime',async({page,browser})=>{
  test.setTimeout(60000);
  const workflow:WorkflowState={tables:structuredClone(data),mutations:[]};workflow.tables.purchase_order_dispatches=[];
  const order=workflow.tables.sales_orders.find(row=>row.id===fixture.customerOrderId)!;
  const shipment=workflow.tables.shipments.find(row=>row.order_id===order.id)!;
  shipment.status='processing';shipment.shipment_events=[{status:'processing',note:'Local fixture order preparation',occurred_at:'2026-11-17T08:00:00Z'}];order.shipments=[shipment];
  const employeeUnexpected=await setup(page,true,undefined,workflow);
  const customerContext=await browser.newContext({viewport:{width:1280,height:1000}});
  const customer=await customerContext.newPage();
  try{
    await customer.clock.install();
    const customerUnexpected=await setup(customer,true,undefined,workflow);
    await customer.goto('/GSCM401ERP/');await customer.getByRole('button',{name:'My account and orders',exact:true}).click();
    const account=customer.getByRole('dialog',{name:'My account & orders',exact:true});
    const route=account.locator('.wcw-tracking-route');
    await expect(route).toHaveAttribute('data-stage','preparing');
    let previousMarker=await route.locator('.wcw-route-marker').getAttribute('transform');
    for(const line of order.sales_order_lines as Row[])line.reserved_quantity=0;
    await customer.clock.fastForward(5500);await expect(route).toHaveAttribute('data-stage','backorder');
    previousMarker=await route.locator('.wcw-route-marker').getAttribute('transform');
    await page.goto('/GSCM401ERP/employee/');await page.getByRole('button',{name:'Sales orders',exact:true}).click();
    const card=page.locator(`[data-order-id="${order.id}"]`);
    await card.getByRole('button',{name:'Check stock & fulfill order',exact:true}).click();
    const drawer=page.getByRole('dialog',{name:`Order ${fixture.customerOrderNumber} · journey & actions`,exact:true});
    await expect(drawer.getByRole('button',{name:'Mark packed',exact:true})).toBeVisible();
    for(const [phase,next] of [['fulfilled','Mark packed'],['packed','Record transfer to pickup store'],['in_transit','Mark ready for pickup'],['ready','Record collection'],['complete',null]] as const){
      await customer.clock.fastForward(5500);
      await expect(route).toHaveAttribute('data-stage',phase);
      const marker=await route.locator('.wcw-route-marker').getAttribute('transform');
      expect(marker).not.toBe(previousMarker);previousMarker=marker;
      await expect(account.locator('.customer-order').first()).toHaveAttribute('open','');
      await expect(drawer).toBeVisible();
      if(next){await drawer.getByRole('button',{name:next,exact:true}).click();await expect(drawer.locator('.wcw-tracking-route')).not.toHaveAttribute('data-stage',phase);}
    }
    await expect(drawer.getByRole('heading',{name:'Order collected',exact:true})).toBeVisible();
    await drawer.getByRole('button',{name:'Inventory →',exact:true}).click();
    await expect(page.getByRole('region',{name:'Current order handoff'})).toContainText(`Following order ${fixture.customerOrderNumber}`);
    await page.getByRole('button',{name:'Sales orders',exact:true}).click();await expect(card).toBeVisible();await expect(card).toContainText('Order collected');
    workflow.failOrders=true;await customer.clock.fastForward(5500);
    await expect(account.getByRole('alert')).toContainText('retry automatically');await expect(route).toHaveAttribute('data-stage','complete');
    workflow.failOrders=false;await customer.clock.fastForward(5500);await expect(account.getByRole('alert')).toHaveCount(0);
    await customer.screenshot({path:test.info().outputPath('mock-customer-live-journey.png'),fullPage:true});
    await page.screenshot({path:test.info().outputPath('mock-persistent-order-history.png'),fullPage:true});
    expect(workflow.mutations).toEqual(['fulfill_sales_order','update_demo_shipment','update_demo_shipment','advance_order_fulfillment','advance_order_fulfillment']);
    expect(employeeUnexpected).toEqual([]);expect(customerUnexpected).toEqual([]);
  }finally{await customerContext.close();}
});

test('sales orders start with payment, expose SKU receipts, email paid receipts, and search order number SKU or location',async({page})=>{
  const tables=structuredClone(data);
  const paid=tables.sales_orders.find(row=>row.id===fixture.customerOrderId)!;
  const pending={...structuredClone(paid),id:'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee',order_number:9999,status:'placed',payment_status:'unpaid',created_at:'2026-11-30T20:00:00.000Z',shipments:[]};
  tables.sales_orders.push(pending);
  const workflow:WorkflowState={tables,mutations:[]};
  const unexpected=await setup(page,true,undefined,workflow);
  await page.goto('/GSCM401ERP/employee/');
  await page.getByRole('button',{name:'Sales orders',exact:true}).click();
  const search=page.getByLabel('Search current workspace');
  await expect(search).toHaveAttribute('placeholder','Search by order number, SKU, or location');

  await search.fill('9999');
  const pendingCard=page.locator(`[data-order-id="${pending.id}"]`);
  await expect(pendingCard).toBeVisible();
  await expect(pendingCard.locator('.payment-pending')).toHaveText('Payment pending');
  await expect(pendingCard.locator('.order-mini-journey li').nth(0)).toHaveText('Payment received');
  await expect(pendingCard.locator('.order-mini-journey li').nth(1)).toHaveText('Order placed');

  await search.fill('PART-WHEEL-STREET');
  const paidCard=page.locator(`[data-order-id="${paid.id}"]`);
  await expect(paidCard).toBeVisible();
  await search.fill('Logan Storefront');
  await expect(paidCard).toBeVisible();
  await search.fill('');

  await paidCard.getByText('View itemized receipt',{exact:true}).click();
  const receipt=paidCard.locator('.employee-order-receipt');
  await expect(receipt).toContainText('PART-WHEEL-STREET');
  await expect(receipt).toContainText('BIKE-STREET');
  await expect(receipt).toContainText('$970.42');
  await receipt.getByRole('button',{name:'Send receipt to customer',exact:true}).click();
  await expect(page.getByRole('status')).toContainText('Receipt sent to mock.manager@example.test.');
  expect(workflow.mutations).toEqual(['send-order-receipt']);
  expect(unexpected).toEqual([]);
});

test('simple supply forecast uses paid history, updates visuals and prepares purchases without posting work', async ({page},testInfo) => {
  const tables=structuredClone(data),workflow:WorkflowState={tables,mutations:[]};
  const bike=tables.items.find(item=>item.sku==='BIKE-STREET')!,store=tables.locations.find(row=>row.name==='Logan Storefront')!,wheel=tables.items.find(item=>item.sku==='PART-WHEEL-STREET')!;
  tables.inventory=tables.inventory.map(row=>({...row,on_hand:0,reserved:0}));tables.production_orders=[];tables.purchase_orders=[];
  tables.sales_orders=Array.from({length:8},(_,index)=>({id:`forecast-history-${index}`,order_number:9000+index,location_id:store.id,status:'closed',payment_status:'paid',requested_at:new Date(Date.UTC(2026,9,5+index*7,18)).toISOString(),sales_order_lines:[{item_id:bike.id,quantity:2,fulfilled_quantity:2,reserved_quantity:0}],total:1798}));
  const errors:string[]=[];page.on('pageerror',e=>errors.push(e.message));
  const unexpected=await setup(page,true,undefined,workflow);
  await page.route('**/rest/v1/rpc/fulfillment_snapshot',route=>route.request().method()==='OPTIONS'?route.fallback():route.fulfill({status:200,headers:{'content-type':'application/json','access-control-allow-origin':'*'},body:JSON.stringify({as_of:'2026-12-01T18:00:00Z',items:tables.items,locations:tables.locations,inventory:tables.inventory,bom:tables.bom_lines,purchase_orders:[],production_orders:[],demand:[],links:[]})}));
  await page.goto('/GSCM401ERP/employee/?workspace=supply-lab');
  await expect(page.getByRole('heading',{name:'How many bikes will we need?'})).toBeVisible();
  await page.getByLabel('Forecast bike',{exact:true}).selectOption(String(bike.id));await page.getByLabel('Forecast location',{exact:true}).selectOption(String(store.id));
  await expect(page.getByLabel('Expected bike sales',{exact:true})).toHaveValue('8');
  await expect(page.getByRole('img',{name:/Weekly bike demand: 16 paid units/})).toBeVisible();
  await expect(page.getByRole('button',{name:'Play simulation',exact:true})).toHaveCount(0);
  const row=page.locator('.forecast-part-row',{hasText:String(wheel.name)});await expect(row).toContainText('16 needed');
  await page.getByLabel('Expected bike sales',{exact:true}).fill('12');await expect(row).toContainText('24 needed');await expect(page.locator('.forecast-summary article').nth(1)).toContainText('12');
  await expect(page.getByRole('img',{name:/0 finished bikes, 0 in production, 12 new builds needed/})).toBeVisible();
  await page.screenshot({path:testInfo.outputPath('simple-forecast-desktop.png'),fullPage:true});
  await page.setViewportSize({width:720,height:1000});expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1)).toBe(true);
  await page.setViewportSize({width:390,height:844});expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1)).toBe(true);
  await page.locator('.forecast-demand').screenshot({path:testInfo.outputPath('simple-forecast-mobile-chart.png')});
  await page.getByLabel('Expected bike sales',{exact:true}).fill('');await expect(page.locator('.simple-forecast').getByRole('alert')).toContainText('whole forecast quantity');await expect(page.locator('.forecast-part-list')).toHaveCount(0);
  await page.getByRole('button',{name:'Use history estimate (8)',exact:true}).click();await expect(row).toContainText('16 needed');
  await row.getByRole('button',{name:'Review purchase',exact:false}).click();
  await expect(page.getByRole('heading',{name:'Create purchase order',exact:true})).toBeVisible();await expect(page.getByLabel('PO part for line 1')).toHaveValue(String(wheel.id));await expect(page.getByLabel('PO quantity for line 1')).toHaveValue('16');
  expect(workflow.mutations).toEqual([]);expect(unexpected).toEqual([]);expect(errors).toEqual([]);
});

 test('the old public lab link opens the employee forecast instead of a simulation',async({page})=>{
  const unexpected=await setup(page,false);await page.goto('/GSCM401ERP/supply-chain/');
  await expect(page).toHaveURL(/\/GSCM401ERP\/employee\/\?workspace=supply-lab$/);await expect(page.getByRole('heading',{name:'Welcome to the workspace.'})).toBeVisible();expect(unexpected).toEqual([]);
});


test('a failed first sales-history read never becomes a zero-demand forecast and can be retried',async({page})=>{
  const workflow:WorkflowState={tables:structuredClone(data),mutations:[],failOrders:true};
  const unexpected=await setup(page,true,undefined,workflow);await page.goto('/GSCM401ERP/employee/?workspace=supply-lab');
  await expect(page.locator('.simple-forecast').getByRole('status')).toContainText('could not be confirmed');
  await expect(page.getByLabel('Expected bike sales',{exact:true})).toHaveCount(0);await expect(page.locator('.forecast-summary')).toHaveCount(0);
  workflow.failOrders=false;await page.getByRole('button',{name:'Refresh data',exact:true}).click();
  await expect(page.getByLabel('Expected bike sales',{exact:true})).toBeVisible();expect(workflow.mutations).toEqual([]);expect(unexpected).toEqual([]);
});


async function phoneLink(page:Page){
  const qr=page.getByRole('img',{name:'QR code to connect your phone scanner',exact:true});await expect(qr).toBeVisible();
  const pixels=await qr.evaluate(async element=>{
    const source=new XMLSerializer().serializeToString(element),image=new Image(),url=URL.createObjectURL(new Blob([source],{type:'image/svg+xml'}));
    // This is an isolated, aligned QR, not a camera scene. Integral scaling and pure
    // decoding test the actual SVG payload without the detector's finder heuristics.
    const size=(element as SVGSVGElement).viewBox.baseVal.width*8;
    image.src=url;await image.decode();const canvas=document.createElement('canvas');canvas.width=size;canvas.height=size;const ctx=canvas.getContext('2d')!;ctx.imageSmoothingEnabled=false;ctx.fillStyle='white';ctx.fillRect(0,0,size,size);ctx.drawImage(image,0,0,size,size);URL.revokeObjectURL(url);
    const rgba=ctx.getImageData(0,0,size,size).data;return {size,gray:Array.from({length:size*size},(_,i)=>rgba[i*4])};
  });
  const value=new QRCodeReader().decode(new BinaryBitmap(new HybridBinarizer(new RGBLuminanceSource(Uint8ClampedArray.from(pixels.gray),pixels.size,pixels.size))),new Map([[DecodeHintType.PURE_BARCODE,true]])).getText();
  const link=new URL(value);expect(link.pathname).toBe('/GSCM401ERP/phone-scanner/');expect(link.search).toBe('');expect(link.hash).toContain('room=');return value;
}
async function sendPhoneBarcode(page:Page,value:string){await page.getByLabel('Printed barcode or SKU',{exact:true}).fill(value);await page.getByRole('button',{name:'Use barcode',exact:true}).click();}

test('phone QR pairing decodes a camera label into POS, safely retries a lost ack, rejects another phone and disconnects',async({page,browser},testInfo)=>{
  const tables=structuredClone(data),workflow:WorkflowState={tables,mutations:[]},relay=phoneRelay();
  const errors:string[]=[];page.on('pageerror',e=>errors.push(e.message));
  const unexpected=await employee(page,undefined,workflow);await relay.attach(page);
  const bike=tables.items.find(row=>row.sku==='BIKE-STREET')!;
  await page.getByRole('button',{name:'Barcode labels',exact:true}).click();await page.getByRole('button',{name:'Print barcode labels',exact:true}).click();
  const labels=page.getByRole('dialog',{name:'Product barcode labels'}),svg=await labels.getByRole('img',{name:`Barcode ${bike.barcode}`,exact:true}).evaluate(e=>new XMLSerializer().serializeToString(e));
  await labels.getByRole('button',{name:/^Close /}).click();await page.getByRole('button',{name:'Point of sale',exact:true}).click();await page.getByRole('button',{name:'Scan with phone',exact:true}).click();
  const link=await phoneLink(page);await page.getByRole('dialog',{name:'Scan with your phone'}).screenshot({path:testInfo.outputPath('phone-pair-qr.png')});
  const context=await browser.newContext({viewport:{width:390,height:844}}),phone=await context.newPage();phone.on('pageerror',e=>errors.push(e.message));const phoneUnexpected=await setup(phone,false);await relay.attach(phone);await phone.goto(link);
  await expect(page.getByRole('button',{name:'Phone connected',exact:true})).toBeVisible();await expect(phone.getByRole('heading',{name:'Scan to add to sale',exact:true})).toBeVisible();expect(new URL(phone.url()).hash).toBe('');
  await phone.evaluate(async source=>{
    const canvas=document.createElement('canvas');canvas.width=1280;canvas.height=720;const ctx=canvas.getContext('2d')!,picture=new Image(),url=URL.createObjectURL(new Blob([source],{type:'image/svg+xml'}));picture.src=url;await picture.decode();URL.revokeObjectURL(url);
    const draw=()=>{ctx.fillStyle='white';ctx.fillRect(0,0,1280,720);ctx.drawImage(picture,(1280-picture.width*3)/2,(720-picture.height*3)/2,picture.width*3,picture.height*3)};draw();
    Object.defineProperty(navigator.mediaDevices,'getUserMedia',{configurable:true,value:async()=>{const stream=canvas.captureStream(10);(window as Window&{phoneTestStream?:MediaStream}).phoneTestStream=stream;const timer=setInterval(draw,100);stream.getVideoTracks()[0].addEventListener('ended',()=>clearInterval(timer));return stream;}});
  },svg);
  await phone.getByRole('button',{name:'Start camera',exact:true}).click();await expect(page.locator('.cart-row b')).toHaveText('1');await expect(phone.getByText(`Accepted ${bike.barcode} on the laptop.`,{exact:true})).toBeVisible();
  expect(await phone.evaluate(()=>(window as Window&{phoneTestStream?:MediaStream}).phoneTestStream?.getTracks().every(t=>t.readyState==='ended'))).toBe(true);
  relay.dropTo(phone,true);await sendPhoneBarcode(phone,String(bike.barcode));await expect(page.locator('.cart-row b')).toHaveText('2');
  await expect(phone.getByRole('button',{name:'Retry same scan',exact:true})).toBeEnabled({timeout:10000});relay.dropTo(phone,false);await phone.getByRole('button',{name:'Retry same scan',exact:true}).click();await expect(phone.locator('.phone-pending-scan')).toHaveCount(0);await expect(page.locator('.cart-row b')).toHaveText('2');
  const otherContext=await browser.newContext(),other=await otherContext.newPage();await setup(other,false);await relay.attach(other);await other.goto(link);await expect(other.getByRole('heading',{name:'Pairing ended',exact:true})).toBeVisible();await expect(other.getByRole('status')).toContainText('Another phone is already paired');
  await sendPhoneBarcode(phone,'200000000007');await expect(phone.locator('.phone-scanner-card').getByRole('alert')).toContainText('inventory-only');await expect(page.locator('.cart-row b')).toHaveText('2');
  await phone.screenshot({path:testInfo.outputPath('phone-scanner-mobile.png'),fullPage:true});expect(await phone.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1)).toBe(true);
  await page.getByRole('button',{name:'Disconnect phone',exact:true}).click();await expect(phone.getByRole('heading',{name:'Pairing ended',exact:true})).toBeVisible();await expect(phone.getByRole('button',{name:'Start camera',exact:true})).toHaveCount(0);
  expect(workflow.mutations).toEqual([]);expect(unexpected).toEqual([]);expect(phoneUnexpected).toEqual([]);expect(errors).toEqual([]);await otherContext.close();await context.close();
});

test('phone receiving scans fill one PO draft and stop when the employee leaves that workspace',async({page,browser})=>{
  const tables=structuredClone(data),workflow:WorkflowState={tables,mutations:[]},relay=phoneRelay(),stock=structuredClone(tables.inventory),po=tables.purchase_orders[0],line=(po.purchase_order_lines as Row[])[0],item=tables.items.find(i=>i.id===line.item_id)!;
  line.quantity_received=0;line.quantity_ordered=5;po.status='sent';
  const unexpected=await employee(page,undefined,workflow);await relay.attach(page);await page.getByRole('button',{name:'Receiving',exact:true}).click();const card=page.locator('details.receiving-order',{hasText:`PO-${po.po_number}`});await card.getByRole('button',{name:'Scan with phone',exact:true}).click();const link=await phoneLink(page);
  const context=await browser.newContext({viewport:{width:390,height:844}}),phone=await context.newPage();const phoneUnexpected=await setup(phone,false);await relay.attach(phone);await phone.goto(link);await expect(phone.getByRole('heading',{name:`Scan to receive · PO-${po.po_number}`,exact:true})).toBeVisible();
  await sendPhoneBarcode(phone,String(item.barcode));await expect(card.getByLabel(`Received now for ${item.name}`)).toHaveValue('1');await expect(phone.getByRole('button',{name:'Use barcode',exact:true})).toBeDisabled();
  await phone.getByLabel('Printed barcode or SKU',{exact:true}).fill(String(item.barcode));await phone.getByRole('button',{name:'Use barcode',exact:true}).click();await expect(card.getByLabel(`Received now for ${item.name}`)).toHaveValue('2');
  await expect(card.getByRole('button',{name:'Post confirmed receipt',exact:true})).toBeDisabled();expect(tables.inventory).toEqual(stock);expect(workflow.mutations).toEqual([]);
  await page.getByRole('button',{name:'Inventory',exact:true}).click();await expect(phone.getByRole('heading',{name:'Pairing ended',exact:true})).toBeVisible();expect(unexpected).toEqual([]);expect(phoneUnexpected).toEqual([]);await context.close();
});

test('expired or missing phone QR links do not open a camera or expose the employee workspace',async({page})=>{
  await setup(page,false);await page.goto('/GSCM401ERP/phone-scanner/');await expect(page.getByRole('heading',{name:'Pairing ended',exact:true})).toBeVisible();await expect(page.getByRole('status')).toContainText('missing or expired');await expect(page.getByRole('button',{name:'Start camera',exact:true})).toHaveCount(0);await expect(page.getByRole('navigation',{name:'ERP modules'})).toHaveCount(0);
});

test('production capacity identifies the limiting part, respects reservations and incoming POs, and follows quantity and warehouse selections',async({page},testInfo)=>{
  const tables=structuredClone(data),workflow:WorkflowState={tables,mutations:[]};
  const bike=tables.items.find(item=>item.sku==='BIKE-STREET')!,warehouse=tables.locations.find(location=>location.city==='Logan'&&location.location_type==='warehouse')!,other=tables.locations.find(location=>location.city==='Provo'&&location.location_type==='warehouse')!;
  const recipe=tables.bom_lines.filter(line=>line.parent_item_id===bike.id),limiting=recipe.find(line=>Number(line.quantity_per)===2)!,part=tables.items.find(item=>item.id===limiting.component_item_id)!;
  for(const stock of [...tables.inventory,...tables.inventory_by_location]){
    const line=recipe.find(line=>line.component_item_id===stock.item_id);if(!line)continue;
    if(stock.location_id===warehouse.id){stock.on_hand=Number(line.quantity_per)*12;stock.reserved=0;if(stock.item_id===part.id){stock.on_hand=11;stock.reserved=3;}}
    if(stock.location_id===other.id){stock.on_hand=Number(line.quantity_per)*2;stock.reserved=0;}
    stock.available=Number(stock.on_hand)-Number(stock.reserved);
  }
  const po={...tables.purchase_orders[0],id:'95000000-0000-0000-0000-000000000001',location_id:warehouse.id,status:'partially_received',purchase_order_lines:[{item_id:part.id,quantity_ordered:100,quantity_received:10}]};
  tables.purchase_orders=[po];tables.purchase_order_lines=[{purchase_order_id:po.id,item_id:part.id,quantity_ordered:100,quantity_received:10}];
  const unexpected=await employee(page,undefined,workflow);await page.getByRole('button',{name:'Production',exact:true}).click();await page.getByRole('combobox',{name:'Finished bike',exact:true}).selectOption(String(bike.id));await page.getByRole('combobox',{name:'Warehouse',exact:true}).selectOption(String(warehouse.id));
  const capacity=page.getByRole('region',{name:'Production capacity',exact:true}),release=page.getByRole('button',{name:'Release work order',exact:true}),quantity=page.getByLabel('Quantity to build',{exact:true});
  await quantity.fill('5');await expect(capacity.getByRole('heading',{name:'Can build 4 bikes now',exact:true})).toBeVisible();await expect(capacity).toContainText(`Limiting part: ${part.name}`);await expect(capacity).toContainText('4 of 5 requested bikes ready');await expect(capacity).toContainText('Need 2 more · 2 on open POs');await expect(release).toBeDisabled();
  const row=page.getByRole('row').filter({hasText:String(part.name)});await expect(row).toContainText('11 on hand − 3 reserved');await expect(row.getByRole('cell',{name:'90',exact:true})).toBeVisible();await expect(row).toHaveClass(/production-limiting-row/);await expect(row.getByRole('button',{name:'Open Receiving →',exact:true})).toBeVisible();
  await capacity.screenshot({path:testInfo.outputPath('production-bottleneck.png')});
  await quantity.fill('4');await expect(capacity).toContainText('Ready to release');await expect(release).toBeEnabled();await expect(capacity.getByRole('progressbar')).toHaveAttribute('value','4');
  await quantity.fill('1.5');await expect(release).toBeDisabled();await expect(capacity).toContainText('Enter a positive whole quantity');await quantity.fill('4');
  await page.getByRole('combobox',{name:'Warehouse',exact:true}).selectOption(String(other.id));await expect(capacity.getByRole('heading',{name:'Can build 2 bikes now',exact:true})).toBeVisible();await expect(capacity).toContainText('2 of 4 requested bikes ready');await expect(release).toBeDisabled();
  await page.setViewportSize({width:720,height:1000});await capacity.screenshot({path:testInfo.outputPath('production-bottleneck-720.png')});expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth+1)).toBe(true);
  expect(workflow.mutations).toEqual([]);expect(unexpected).toEqual([]);
});

test('production never presents failed supply reads as available capacity and recovers from fresh stored stock',async({page})=>{
  const tables=structuredClone(data),workflow:WorkflowState={tables,mutations:[],failSupply:true};
  const unexpected=await employee(page,undefined,workflow);await page.getByRole('button',{name:'Production',exact:true}).click();
  const capacity=page.getByRole('region',{name:'Production capacity',exact:true}),release=page.getByRole('button',{name:'Release work order',exact:true});
  await expect(capacity.getByRole('heading',{name:'Capacity not confirmed',exact:true})).toBeVisible();await expect(capacity).toContainText('could not refresh');await expect(release).toBeDisabled();
  workflow.failSupply=false;await page.getByRole('button',{name:'Refresh data',exact:true}).click();await expect(capacity.getByRole('heading',{name:/Can build/})).toBeVisible();await expect(release).toBeEnabled();
  workflow.failSupply=true;await page.getByRole('button',{name:'Refresh data',exact:true}).click();await expect(capacity.getByRole('heading',{name:'Capacity not confirmed',exact:true})).toBeVisible();await expect(capacity.getByRole('heading',{name:/Can build/})).toHaveCount(0);await expect(release).toBeDisabled();
  for(const stock of tables.inventory){stock.on_hand=0;stock.reserved=0;}workflow.failSupply=false;
  await page.getByRole('button',{name:'Refresh data',exact:true}).click();await expect(capacity.getByRole('heading',{name:'Can build 0 bikes now',exact:true})).toBeVisible();await expect(release).toBeDisabled();expect(workflow.mutations).toEqual([]);expect(unexpected).toEqual([]);
});

test('completed counter sale 216 stays out of overview and pickup work, with saved money and stock impact visible in history',async({page},testInfo)=>{
  const tables=structuredClone(data),workflow:WorkflowState={tables,mutations:[]};
  const bike=tables.items.find(item=>item.sku==='BIKE-STREET')!,store=tables.locations.find(location=>location.name==='Logan Storefront')!;
  const counter={...tables.sales_orders[0],id:'96000000-0000-0000-0000-000000000216',order_number:216,location_id:store.id,status:'fulfilled',payment_status:'paid',checkout_channel:null,shipments:[],sales_order_lines:[{item_id:bike.id,quantity:1,unit_price:100,unit_cost:60,inventory_location_id:store.id,fulfilled_quantity:1,reserved_quantity:0,items:{name:bike.name,sku:bike.sku}}]};
  const online={...counter,id:'96000000-0000-0000-0000-000000000217',order_number:217,status:'confirmed',checkout_channel:'online',sales_order_lines:[{...counter.sales_order_lines[0],fulfilled_quantity:0,reserved_quantity:1}]};
  tables.sales_orders=[counter,online];tables.shipments=[];
  tables.inventory_movements=[{id:'move-216',item_id:bike.id,location_id:store.id,quantity_delta:-1,unit_cost:60,reference_type:'sales_order',reference_id:counter.id,reason_code:'POS_SALE',actor_id:manager.id,created_at:new Date().toISOString()}];
  tables.financial_entries=[{id:'rev-216',reference_id:counter.id,reference_type:'pos_revenue',account:'Revenue',debit:0,credit:100,entry_date:new Date().toISOString().slice(0,10)},{id:'cost-216',reference_id:counter.id,reference_type:'pos_cogs',account:'Cost of Goods Sold',debit:60,credit:0,entry_date:new Date().toISOString().slice(0,10)},{id:'tax-216',reference_id:counter.id,account:'Sales Tax Payable',debit:0,credit:7.3,entry_date:new Date().toISOString().slice(0,10)}];
  const unexpected=await employee(page,undefined,workflow);
  await expect(page.locator('.ops-at-a-glance button').filter({hasText:'To prepare'}).locator('strong')).toHaveText('1');
  await expect(page.locator('.ops-at-a-glance button').filter({hasText:'Finish handoff'}).locator('strong')).toHaveText('0');
  await expect(page.locator('.follow-order-fields select option').filter({hasText:'216'})).toHaveCount(0);
  await page.getByRole('button',{name:'Sales orders',exact:true}).click();const card=page.locator('[data-order-id="'+counter.id+'"]');
  await expect(card).toContainText('Counter sale complete');await expect(card.getByRole('button',{name:'Mark packed',exact:true})).toHaveCount(0);
  await page.getByRole('button',{name:'Inventory',exact:true}).click();await page.getByRole('textbox',{name:'Search current workspace',exact:true}).fill('216');const impact=page.getByRole('region',{name:'Street Bike inventory activity report',exact:true});
  await expect(impact).toContainText('Logan Storefront');await expect(impact.getByRole('cell',{name:'-1',exact:true})).toBeVisible();await expect(impact.locator('.inventory-sale-figures b')).toHaveText(['$100.00','$60.00','$40.00','$7.30']);
  await impact.screenshot({path:testInfo.outputPath('inventory-sale-figures.png')});
  await page.getByRole('button',{name:'Sales orders',exact:true}).click();await page.getByRole('combobox',{name:'Order stage',exact:true}).selectOption('complete');await expect(card).toBeVisible();expect(counter.status).toBe('fulfilled');expect(workflow.mutations).toEqual([]);expect(unexpected).toEqual([]);
});

test('POS warns before payment about builds or transfers, enforces cart quantity and rechecks stock after a location change',async({page})=>{
  const tables=structuredClone(data),workflow:WorkflowState={tables,mutations:[]},pos:PosMock={calls:0};
  const bike=tables.items.find(item=>item.sku==='BIKE-STREET')!,logan=tables.locations.find(location=>location.name==='Logan Storefront')!,provo=tables.locations.find(location=>location.name==='Provo Storefront')!,warehouse=tables.locations.find(location=>location.name==='Logan Warehouse')!;
  for(const stock of [...tables.inventory,...tables.inventory_by_location])if(stock.item_id===bike.id){stock.on_hand=stock.location_id===warehouse.id?4:0;stock.reserved=0;stock.available=stock.on_hand;}
  const unexpected=await employee(page,pos,workflow);await page.getByRole('button',{name:'Point of sale',exact:true}).click();await page.getByRole('combobox',{name:'Storefront',exact:true}).selectOption(String(logan.id));
  const product=page.locator('.product-card').filter({hasText:'BIKE-STREET'}),pay=page.getByRole('button',{name:'Pay with Stripe (test)',exact:true});await expect(product).toBeDisabled();await expect(product).toContainText('Transfer from warehouse first');
  await page.getByLabel('Scan barcode',{exact:true}).fill(String(bike.barcode));await page.getByLabel('Scan barcode',{exact:true}).press('Enter');await expect(page.locator('.notice.banner')).toContainText('Transfer stock to the storefront');await expect(page.locator('.cart-row')).toHaveCount(0);
  for(const stock of [...tables.inventory,...tables.inventory_by_location])if(stock.item_id===bike.id&&stock.location_id===logan.id){stock.on_hand=1;stock.available=1;}
  await page.getByRole('button',{name:'Refresh data',exact:true}).click();await expect(product).toBeEnabled();await product.click();await expect(pay).toBeEnabled();await expect(page.getByRole('button',{name:'Add one Street Bike',exact:true})).toBeDisabled();
  await page.getByRole('combobox',{name:'Storefront',exact:true}).selectOption(String(provo.id));await expect(pay).toBeDisabled();await expect(page.locator('.pos-stock-warning')).toContainText('build or restock');
  await pay.evaluate(button=>button.dispatchEvent(new MouseEvent('click',{bubbles:true})));expect(pos.calls).toBe(0);expect(workflow.mutations).toEqual([]);expect(unexpected).toEqual([]);
});

test('saved financial and inventory postings update inline in Inventory on a Realtime event',async({page})=>{
  const tables=structuredClone(data),workflow:WorkflowState={tables,mutations:[]},relay=phoneRelay(),bike=tables.items.find(item=>item.sku==='BIKE-STREET')!,store=tables.locations.find(location=>location.name==='Logan Storefront')!;
  const order={...tables.sales_orders[0],id:'96000000-0000-0000-0000-000000000218',order_number:218,tax_amount:0,location_id:store.id,status:'confirmed',payment_status:'paid',checkout_channel:'pos',shipments:[],sales_order_lines:[{item_id:bike.id,quantity:1,unit_price:100,unit_cost:60,fulfilled_quantity:0,reserved_quantity:1,items:{name:bike.name,sku:bike.sku}}]};
  tables.sales_orders=[order];tables.inventory_movements=[];tables.financial_entries=[];
  const unexpected=await setup(page,true,undefined,workflow);await relay.attach(page);await page.goto('/GSCM401ERP/employee/');await expect(page.getByRole('heading',{name:'Good day, team'})).toBeVisible();
  await page.getByRole('button',{name:'Inventory',exact:true}).click();await page.getByRole('textbox',{name:'Search current workspace',exact:true}).fill('218');const impact=page.getByRole('region',{name:'Street Bike inventory activity report',exact:true});await expect(impact).toContainText('Saved revenue and cost entries could not both be confirmed');
  order.status='closed';order.sales_order_lines[0].fulfilled_quantity=1;order.sales_order_lines[0].reserved_quantity=0;
  tables.inventory_movements.push({id:'move-218',item_id:bike.id,location_id:store.id,quantity_delta:-1,unit_cost:60,reference_type:'sales_order',reference_id:order.id,reason_code:'POS_SALE',actor_id:manager.id,created_at:new Date().toISOString()});
  tables.financial_entries.push({id:'rev-218',reference_id:order.id,account:'Revenue',debit:0,credit:100,entry_date:new Date().toISOString().slice(0,10)},{id:'cost-218',reference_id:order.id,account:'Cost of Goods Sold',debit:60,credit:0,entry_date:new Date().toISOString().slice(0,10)});
  await expect.poll(()=>relay.emitChange('financial_entries')).toBeGreaterThan(0);
  await expect(impact.locator('.inventory-sale-figures b')).toHaveText(['$100.00','$60.00','$40.00','$0.00'],{timeout:5000});await expect(impact.getByRole('cell',{name:'-1',exact:true})).toBeVisible();expect(workflow.mutations).toEqual([]);expect(unexpected).toEqual([]);
});
