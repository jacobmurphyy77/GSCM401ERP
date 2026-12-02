# Wasatch Cycle Works ERP

A demo ERP foundation for a fictional bike retailer and assembler. It is built with Next.js, TypeScript, and Supabase.

**Use the app:** https://jacobmurphyy77.github.io/GSCM401ERP/ — no installation or GitHub account is needed to browse. Employees sign in through the Employee sign in link with an assigned staff account.

**Develop the app:** Start with [the developer setup and publishing guide](CONTRIBUTING.md). Editable source lives on `main`; reviewed changes merged into `main` are checked, built and published automatically by GitHub Actions. Supabase remains the shared database and authentication service. Both providers' free plans have usage limits.

**Explain the connected ERP:** Employee Overview now brings together current priorities, one followed order, and an expandable live fulfillment check. See [Connected operations](docs/CONNECTED-OPERATIONS.md) for the simple presentation flow, planning assumptions, and additive database migration 008.

## Customer store and employee workspace

The homepage is the public bike storefront. Visitors can browse bike images, select a pickup store, check live availability, and build a saved bag before signing in. Customer accounts can review their own orders and shipment timelines. The charcoal, white, and muted-blue brand includes an SVG mountain-and-chain logo; generated bike images are labeled as illustrative.

The **Employee sign in** link opens `/employee/`, where an authenticated employee role is required before operational data is loaded. Existing employees keep their accounts and the Overview, POS, Inventory, Production, Purchasing, MRP, Reports, and Shipments workflows. Customer accounts do not gain employee access by visiting this route. No new database migration is needed for this storefront update.

`npm run test:storefront` checks stored-data cart calculations, tax changes, restored bags, store availability, and employee-role boundaries. `npm run build:pages` exports both the storefront and employee routes.

The storefront includes an edge-to-edge Wasatch panorama, a bike collection, and a parts collection. Bike details show component quantities from the stored BOM; part details link back to the bike builds that use them. Apply `supabase/migrations/202611160002_retail_parts.sql` after the foundation migration to enable the approved component retail prices and parts checkout. Parts use the selected pickup city's back-warehouse stock, shared with production. The migration preserves existing orders' stock locations, releases reservations correctly on cancellation, and nets MRP against unreserved warehouse inventory.

## Local setup

1. Use Node.js 20 or newer.
2. Install dependencies with `npm ci`.
3. Copy `.env.example` to `.env.local` and set the Supabase URL and publishable key.
4. When using the existing shared project, keep its database intact; do not rerun the foundation seed or reset it. Only a maintainer setting up a separate empty project should apply migrations in order.
5. Run `npm run dev` and open http://localhost:3000.

The migration creates the base ERP schema, demo products and locations, the WRIGHTISCOOL first-order discount, six months of generated sales, live inventory and financial views, and POS/inventory/purchasing/production database operations. It uses editable 2026 Q4 city-level tax rates for the named storefront cities and supplied ZIP codes, based on the [Utah State Tax Commission rate table](https://files.tax.utah.gov/tax/salestax/rate/26q4simple.pdf). For tax compliance, use the Commission's address or ZIP+4 lookup for a real storefront.

New accounts are customer accounts. An administrator must assign staff roles in Supabase before those accounts can use operational modules. The project’s first staff role can be assigned with:

```sql
update public.profiles set role = 'manager' where id = '<auth-user-id>';
```

## ERP walkthrough notes

For the rubric's POS and barcode capabilities, read [Understanding POS and barcodes](docs/POS-AND-BARCODES.md): exact transaction flow, prices versus inventory costs, receipt/report calculations, printed scanning, receiving, adjustments and demo explanations.

The prepared [audited ERP release](docs/ERP-RELEASE.md) fixes cross-module calculations and workflow failures and adds required Stripe POS checkout. [Audit evidence](docs/ERP-AUDIT.md) records the reproduced failures and tests. Apply the atomic Supabase upgrade and new payment function before publishing its matching frontend.

- A paid pickup order reserves available stock. Unfilled quantities remain visible as a backorder with an estimated date; the order contributes component demand to the MRP view.
- MRP groups confirmed demand into weekly component requirements from the bike bill of materials, subtracts on-hand inventory and open purchase quantities, and calculates the latest order date from the component lead time.
- A purchase receipt updates inventory quantity and weighted average cost. Production issues BOM components and records good and scrapped output. Fulfillment reduces reserved and on-hand stock.
- POS, returns, purchases, and production write operational and financial records used by the P&L, inventory valuation, turnover, and supplier scorecard views.
- The application was built with OpenAI Codex; GitHub holds the source and Supabase holds authentication and ERP records.

## Current scope

Staff workflows include POS checkout, printed Code 128 labels, camera/USB/manual barcode scanning, inventory adjustments and transfers, returns and exchanges, purchase orders and receipts, production orders, four-week MRP, financial and supplier reports, and in-app shipment status timelines. Customer accounts can browse pickup-store inventory, choose a part before selecting its bike fit, submit orders, and pay through Stripe Checkout. A Stripe webhook confirms paid orders; confirmation-email delivery through Resend remains paused pending sender configuration. The database is the source of truth for displayed totals, generated six-month sales history, inventory, and operations records. Realtime subscriptions refresh shared inventory, orders, and shipment updates. Customer tracking also refreshes every five seconds while the account is visible, with distinct fulfillment/packing/transfer milestones. Employee orders retain their history and next action through collection, with a persistent cross-workspace order context.

The customer Stripe sandbox functions are deployed; the user previously reported a successful checkout. The new employee POS function remains part of the pending audited release. Use Stripe test mode for class demos. Email delivery additionally requires a configured Resend sender. The chosen shipment tracking is simulated in-app, not connected to a carrier. Camera scanning requires HTTPS and permission on the demonstration device; printed-paper performance still needs a physical test. Do not use the seeded demo history or city-level tax rates as production business records or tax advice.

Purchasing includes stored-data PO previews, print/save PDF, standalone document download, and supplier email drafts. Sending is manual through the employee’s email app. After actual sending, a staff-only confirmation is saved in Supabase using migration 007; that audit migration remains pending in the live project. Drafts/exports never claim delivery. See the operations release guide for the single SQL setup step. Full live acceptance of all 12 assignment capabilities remains separate from the automated tests.

### Payment and email setup

Follow [the Stripe sandbox setup guide](docs/STRIPE-DEMO-SETUP.md) for the exact secret names, payment migration, four dashboard-ready Edge Functions, webhook events, and test cards. The payment code refuses live Stripe keys and verifies the stored amount/currency before confirming an order. A return URL alone cannot mark an order paid. Checkout retries reuse the existing order and Stripe session; duplicate webhooks post financial entries and the email outbox once.

Run `npm run prepare:stripe` to regenerate the single-file dashboard deployments after editing function source. Actual confirmation email delivery additionally requires a Resend sender and API key; missing configuration is recorded as an email failure, independently of successful payment.

## Hosting and services

The GitHub repo holds the source, GitHub Pages serves the frontend, and Supabase stores authentication and ERP data. The app uses Next.js static export; all database writes and provider integrations run in Supabase. Apply the migration before creating the first staff account, then promote that account with the SQL above. A publishable key is public by design and belongs in `.env.local` for local work and in the build environment for deployment. Never use a Supabase secret/service-role key in browser code or GitHub.

GitHub Actions publishes the site from `main` using `.github/workflows/pages.yml`. Set **Settings → Pages → Source → GitHub Actions** and configure the public Supabase key as described in [CONTRIBUTING.md](CONTRIBUTING.md). The historical `gh-pages` branch is generated output from earlier releases and is no longer the publishing source.

Run `npm run build:pages` to verify `out/` with the repository base path and `.nojekyll` marker. `npm run build` creates a static export for a root-domain host. Do not deploy the Pages export at a domain root without rebuilding for that host. `npm start` serves the root-domain export locally.

Set Supabase **Authentication → URL Configuration → Site URL** to the published app URL and add the same URL as an allowed redirect. This is separate from signing in to the Supabase dashboard.

## Operations upgrade

See [the operations release guide](docs/OPERATIONS-RELEASE.md) for camera/USB barcode scanning, printable labels, bike-specific components, task queues, manager employee creation, customer order journeys, filterable reports and supplier workflows. Read-only live checks confirm migrations 004–006 are reflected in the catalog/workflow tables, and the manager has confirmed the Team access list loads. All 35 model-specific part prices use proportional stored bike costs with a 50% markup. No npm command is needed to use the hosted app.

## Report drill-downs

Every headline number in Reports (and every Profit & Loss line) opens a "Behind the number" window: the formula with the live values filled in, and the stored records that add up to it — journal entries for revenue/COGS/expenses, booked orders, each stock bin's on hand × weighted average cost (click a bin for its cost movements), turnover by product, and every purchase order behind a supplier's actual-versus-quoted lead time. Each window can be searched and exported to CSV. The replenishment table can show active items, only items needing reorder, or all bins including legacy parts, and shows days of supply and an order-by date for every active item with demand.

The Financial overview also has a comparative income statement (this period against the prior period of the same length, with % change) that can be printed or saved as PDF and downloaded as CSV, and a Key ratios panel — gross margin, GMROI, annual inventory turnover, days of inventory, sell-through, return rate, supplier on-time rate and days payable — each compared with the prior period and clickable to its formula and records.

The complete upgrade in [the current release guide](docs/ERP-RELEASE.md) includes `supabase/migrations/202611300009_supplier_history_and_cost_trail.sql`. It adds eight closed, settled historical purchase orders per supplier (demo history, like the generated sales; it does not change stock, costs or financial entries) and lets staff read stock movements for the cost trail. Running it again does nothing.

### Supply forecast

**Employee workspace → Supply forecast** shows one bike and pickup location at a time. It estimates the next 2, 4 or 8 weeks from eight complete weeks of paid orders, and lets the team enter an adjusted sales quantity. Three visuals explain historical versus forecast demand, finished-stock/build coverage, and component shortages. Review purchase, production or transfer drafts through the existing ERP workflows. Forecasting itself makes no inventory or order changes. The former `/supply-chain/` link now opens the authenticated employee forecast. See [the forecast guide](docs/SUPPLY-FORECAST.md).

### Phone-to-laptop barcode scanning

Choose **Scan with phone** in POS, inventory scanning or a Receiving PO. Scan the laptop's temporary QR using the phone's Camera app, then scan printed product labels on the phone. Accepted values appear in the paired laptop workspace; business posting remains there. The encrypted, temporary connection uses the existing Supabase Realtime service and needs no new database setup. See [the phone scanner guide](docs/PHONE-SCANNER.md).

### Production bottlenecks

The Production form shows **Can build X bikes now**, the limiting BOM parts and the missing quantities for the requested build. It uses unreserved physical component stock at the selected warehouse; incoming POs count only after receiving. The parts table explains each part's capacity and links to receiving or purchasing. Release remains subject to database stock validation. See [production capacity and standard automatic posting](docs/PRODUCTION-CAPACITY.md).

### Counter sales and inventory transaction tracing

POS is for finished, available stock: product cards and checkout explain shortages, required builds and storefront transfers before payment. Completed counter sales are excluded from preparation and pickup queues. Explicit POS channels and saved historical `POS_SALE` movements identify counter sales; an employee's identity alone does not identify a sale as POS. Original order statuses, inventory and financial history are preserved.

In **Inventory**, search an order number to open its affected products and saved stock movements. Select an **O #…** reference in the existing Inventory Activity Report to expand the whole sale's recorded revenue, COGS, gross profit and sales tax inline. There is no additional dashboard panel. POS receipts link to this view. Missing postings or read failures remain unconfirmed; the interface never creates a second deduction to make the display match. Financial and inventory changes refresh through Realtime, focus and polling.
