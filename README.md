# Webwikinger Shopware Connector for PlentyONE

A GPLv3 connector for PlentyONE and Shopware 6. Set up and review a connection
through the PlentyONE UI, REST API or MCP. The relay uses a native PlentyONE
catalogue to send products, prices, stock and images to Shopware and reports
job results back to PlentyONE. The Shopware companion queues orders for
transfer to PlentyONE. The scope and test requirements for each capability
are described below.

## Install the PlentyONE development snapshot

Add this repository as a Git source under **Data & Plugins → Plugins → Git**.
It contains `plugin.json` at the repository root. Install the plugin in a
test plugin set and run a complete deploy. The administrative entry is
**Setup → Markets → Shopware** in the account's assigned backend plugin set.
The API uses the PlentyONE OAuth bearer token of a backend administrator.

The REST prefix is `/rest/webwikinger-shopware/v1`.

For repeatable test deployments, install Playwright with `npm --prefix ops ci`
and run `npx --prefix ops playwright install chromium` or set `PLENTY_CHROME_PATH`
to an existing Chromium executable. Provide `PLENTY_ID`, `PLENTY_USER` and
`PLENTY_PASSWORD` through the process environment or a protected environment
file. Set `PLENTY_TEST_SET_ID`, `PLENTY_TEST_SET_NAME`, `PLENTY_GIT_URL` and,
for a branch other than `main`, `PLENTY_GIT_BRANCH`. Then run
`node ops/deploy-test-set.mjs`. The script requires a set without client links,
registers and installs the public repository if needed, enables the plugin,
and verifies the deployed manifest version after the build.

| Method and suffix | Result |
| --- | --- |
| `GET /health` | Identifies the running plugin API and operations |
| `GET /catalogue/template` | Native PlentyONE template ID to create a product catalogue |
| `POST /setup/drafts/{revision}/catalogue-setup/preview` | Review a new product catalogue and its source mappings |
| `POST /setup/drafts/{revision}/catalogue-setup/apply` | Create or reuse the reviewed inactive catalogue and save a linked draft |
| `GET /setup/drafts/{revision}/translation-preview` | Read a product translation page and its resolved Shopware targets |
| `POST /setup/preview` | Normalized configuration, revision and prerequisites |
| `POST /setup/drafts` | Save an immutable revision of the configuration |
| `GET /setup/drafts` | Paginated draft list, optionally filtered by connection key |
| `GET /setup/drafts/{revision}` | Retrieve the full configuration for one revision |
| `GET /setup/drafts/{revision}/catalogue-preview` | Check the first 25 products of the linked catalogue |
| `GET /setup/drafts/{revision}/catalogue-checkpoint` | Read the next full or incremental product export window |
| `POST /setup/drafts/{revision}/runs` | Store an immutable report for a relay run |
| `GET /connections/{connectionKey}/runs` | Paginated history of finished runs |
| `GET /connections/{connectionKey}/runs/{runId}` | Read a specific run with its confirmed counts |
| `GET /connections/{connectionKey}/automation` | Read job plans, last contact and run status |
| `POST /connections/{connectionKey}/automation/settings` | Set a job interval or pause recurring starts |
| `POST /connections/{connectionKey}/automation/start` | Queue a manual start for the active release |
| `GET /connections/{connectionKey}/issues` | Filter and page through stored catalogue, product and image issues |
| `POST /connections/{connectionKey}/issues/delete-preview` | Count selected issue records and obtain a confirmation |
| `POST /connections/{connectionKey}/issues/delete` | Remove the previously reviewed issue records |
| `POST /connections/{connectionKey}/catalogue-retries` | Queue up to 25 selected open issues for one job |
| `GET /connections/{connectionKey}/catalogue-retries` | Read retry status and results per variation |
| `GET` / `POST /connections/{connectionKey}/state` | Read, release or pause a configuration revision |
| `GET /connections/{connectionKey}/domain-change` | Read a Shopware address change and its verification |
| `POST /connections/{connectionKey}/domain-change/plan` | Prepare a proposed Shopware address on a paused connection |
| `POST /connections/{connectionKey}/domain-change/apply` | Adopt the verified address in a new paused revision |
| `GET /connections/{connectionKey}/maintenance` | Read whether the connection is detached and review its cleanup plan or result |
| `POST /connections/{connectionKey}/maintenance/detach` or `/restore` | Detach or restore a paused connection or one saved only as a draft |
| `POST /connections/{connectionKey}/maintenance/plan` | Count selected connector-owned PlentyONE records |
| `POST /connections/{connectionKey}/maintenance/purge` | Confirm, execute or resume the reviewed cleanup |
| `GET /reference/{kind}` | Look up PlentyONE clients, origins, payment methods, shipping profiles, order statuses, customer classes, sales prices, manufacturers, availabilities, units, categories, property selections or tags |

Example setup request body:

```json
{
  "connectionKey": "shopware-test",
  "label": "Shopware test",
  "shopwareUrl": "https://shopware.example.org",
  "plentyClientId": 1,
  "jobs": { "products": true, "images": true }
}
```

Connection drafts contain no credentials. Direct transport uses HTTPS. A
LAN relay runs in the shop network and can keep the target address locally.
The relays can be invoked externally on a schedule. Native PlentyONE cron
execution and complete legacy migration are still under development.

The setup UI lets you edit sales-channel assignments and reference mappings
including manufacturers, delivery times, units, categories, property selections
and tags. Adding, editing or bulk-removing assignments updates the
draft. Save it and release its revision to apply those changes to the relay.

Enable **Stammdaten** to create and refresh manufacturers, availability-based
delivery times, units and tags referenced in the native catalogue. Existing
explicit mappings take precedence. The product relay prepares any required
connector-owned references before writing the product. A separate reference
data job can refresh those records without touching products via the
Automation tab or `node relay/run-reference-data.mjs --apply`. The job keeps
stable IDs and protects existing manual Shopware entities from overwrite.
Preview its entries with `catalogue_reference_data_preview` via MCP or
`GET /setup/drafts/{revision}/reference-data-preview` via REST.

With **Hersteller-Kontaktdaten übertragen** enabled, the reference job reads
complete PlentyONE manufacturer and responsible-person addresses into the
Shopware custom fields `custom_manufacturer_address` and
`custom_manufacturer_gpsr` on manufacturers managed by this connector. It
passes the address components to Shopware, where the companion formats them
for existing layouts. Registered contact fields must be of type HTML. An incomplete address is skipped. Existing manual
manufacturer mappings keep their own fields. Use `exportManufacturerContacts`
in the setup draft via REST or MCP, or select the option in the legacy
settings review. This requires PlentyONE 0.2.91 and companion 0.1.38.

To fill missing manufacturer logos, add a **Medienordner** mapping with the
PlentyONE key `manufacturer` and the target Shopware folder ID. REST and MCP
accept `{ "plentyId": "manufacturer", "shopwareId": "<folder-id>" }` in
`mappings.mediaFolder`, and the legacy settings review can carry over the
same mapping. The dedicated reference-data job uses this folder for JPEG,
PNG, WebP and GIF logos on managed manufacturers. Set `PLENTY_MEDIA_ORIGINS`
to the approved HTTPS sources and redirect origins. URLs entered with HTTP
are checked over HTTPS. Shopware keeps the first attached logo, including
one assigned manually or during the transfer. Requires PlentyONE 0.2.92 and
companion 0.1.39.

To include the item categories in `plentyCategoryIds`, enter an existing
Shopware category ID in **Shopware-Oberkategorie für Katalogkategorien** or set
`shopwareCategoryRootId` via REST or MCP. The relay creates the required
PlentyONE ancestors and translates their names from the configured client.
A mapped category is reused as it is. Unmapped descendants of a mapped
category are created beneath that target. The configured root is used for
branches without a mapped ancestor. The relay syncs category names,
descriptions, SEO metadata, and parent relationships. Add
`shopwareCategoryCmsPageId` or enter the layout ID under **Shopware-Erlebniswelt
für Katalogkategorien** to assign an existing shop or category page layout to the
managed categories. An empty layout setting leaves the current layout in
Shopware.
The localized content and layout require PlentyONE 0.2.46 and companion 0.1.24.

Under **Zusatzfelder für Kategorien**, choose a PlentyONE category detail and
enter the technical name of its Shopware custom field. REST and MCP accept
the same rules in `categoryCustomFields`, for example
`[{"field":"plenty_category_id","source":"id"}]`. The target must be an active
custom field assigned to categories. Use an integer field for `id`, and a
text or HTML field for `name`, `description`, `shortDescription`, `metaTitle`,
`metaDescription` or `metaKeywords`. The relay uses the corresponding
translation of each managed category. Blank source text clears only the
mapped value. Other custom fields keep their values. Removing a rule leaves
the previous value available in Shopware. This requires PlentyONE 0.2.85 and
companion 0.1.36.

Enable **Kategoriebilder im Stammdatenlauf übertragen** or set
`exportCategoryImages` to sync the primary image of each managed category.
The reference-data job handles images after creating the categories. The
product job can create category links independently. Add the HTTPS host
serving PlentyONE's `/documents/` files to `PLENTY_MEDIA_ORIGINS`. If needed,
set `PLENTY_CATEGORY_MEDIA_ORIGIN` to select one of those approved origins.
The relay reuses matching media, retains manually assigned images and clears
only its own category link when a source image is removed. Media files are
retained for other Shopware assignments. This requires PlentyONE 0.2.47 and
companion 0.1.25.

Enable **Kategoriesortierung aus PlentyONE übernehmen** or set
`exportCategoryOrder` to sort connector-managed siblings after the
reference-data job reads all catalogue pages. Equal positions are ordered by
PlentyONE category ID. A valid Shopware chain keeps the manual categories in
their existing slots. When new categories break the chain, the connector can
rebuild it if the relative order of the other siblings is clear. It then
places the managed siblings after those categories. In either case it updates
the predecessor links needed for navigation. This requires PlentyONE 0.2.48
and companion 0.1.26.

Enable **Sichtbarkeit in Shopware** in the connection or set
`exportProductVisibility` through REST or MCP to publish products in mapped
sales channels. The product preview shows the channels selected from the
PlentyONE variation markets. The relay adds full Shopware visibility for a
missing assignment after confirming the product and removes obsolete links it
created. Existing direct Shopware links keep their visibility level and are
listed as catalogue warnings when that level limits where the product can
appear. Shopware variants without direct assignments inherit visibility from
their parent. This option requires PlentyONE 0.2.43 and Shopware companion
0.1.19. The product must also be active and meet the channel's stock rules.

Under **Produkte und Ausschlüsse**, a variation can point to an existing
Shopware product with the same product number, or be excluded from product
and image transfer. The catalogue preview shows the planned target IDs.
The relay checks an explicit target before making any change. An exclusion
preserves the Shopware product. Restore the automatic target by removing the
override, then save and release the new revision. For automation, use
`productOverrides` in the same REST or MCP setup draft.

## Install the Shopware companion

The companion targets self-hosted Shopware 6.7. With Shopware CLI 0.22.0
installed, build the application and its Administration assets with
`python3 ops/build-shopware.py /tmp/WebwikingerPlenty.zip`. Use `--shopware-cli`
to supply the executable path if needed. In Shopware Admin, go to
**Extensions → My extensions**, upload the ZIP, install it and activate
**Webwikinger PlentyONE**. You can deactivate the extension while retaining
its configuration and queue.

The extension configuration includes **Queue new orders**, disabled by
default and configurable per sales channel. When enabled, checkout queues a
local reference to the order. The admin API can also enqueue an existing
order. Queue entries contain identifiers and timestamps. The order relay
reads the required details directly from Shopware at runtime.

**Orders → PlentyONE transfers** shows the queued and confirmed orders for a
sales channel, including while its capture is paused. The list links to the
Shopware order and shows the confirmed PlentyONE order ID. Order editors can
queue an existing order by its exact Shopware order number when the selected
channel has order capture enabled.

With PlentyONE 0.2.80 and companion 0.1.35, newly transferred orders and
verified legacy adoptions open their original PlentyONE order directly from
this list. For an older receipt, use the MCP tools `order_backend_link_preview`
and `order_backend_link_apply` with the active connection and Shopware order
ID. The relay verifies the existing order in PlentyONE before recording the
system in Shopware. The recorded system is retained if connection settings
change. The destination uses the user's normal PlentyONE login and rights.

In **Storefront product details**, enable the PlentyONE item ID, variation
ID and technical data tab separately for each storefront sales channel.
The companion reads `plentymarkets_itemId`, `plentymarkets_variationId` and
`plentymarkets_technicalData`, including values from the legacy connector.
For new products, send these fields through the main or translation
catalogues. Use integer IDs and localized technical text. Product pages
show the tab only when technical text exists and use Shopware's HTML
sanitizer to preserve supported markup.
For Shopware Admin API automation, the channel-specific system configuration
keys are `WebwikingerPlenty.config.showPlentyItemId`,
`WebwikingerPlenty.config.showPlentyVariationId` and
`WebwikingerPlenty.config.showPlentyTechnicalData`.

In PlentyONE, the direct catalogue fields are `plentyItemId`,
`plentyStorefrontVariationId` and `plentyTechnicalData`. Map the item and
variation IDs and the desired language's technical text in the product
catalogue. Translation catalogues support `plentyTechnicalData`. The legacy
catalogue review carries over these field sources when present.

The authenticated Shopware API prefix is `/api/_action/webwikinger-plenty/v1`.

| Method and suffix | Result |
| --- | --- |
| `GET /health` | Installed companion protocol and queue capability |
| `PUT /products/{productId}/seo-url` | Set a managed canonical product path for a storefront sales channel and language, preserving historical paths and manual overrides. Requires companion 0.1.29. |
| `GET /channels/{salesChannelId}/pending-orders` | Up to 100 pending order references for an enabled channel. Since companion 0.1.1, follow `nextCursor` with `after`. |
| `GET /channels/{salesChannelId}/pending-payments` | Fully paid transactions on transferred orders without a receipt. Requires companion 0.1.9 and `methods`, a comma-separated list of up to 100 Shopware payment method IDs. Follow `nextCursor` with `after`. |
| `GET /channels/{salesChannelId}/pending-captures` | Orders with individual completed captures awaiting receipt, including partial payments. Requires companion 0.1.11 and the same method filter and pagination. |
| `GET /channels/{salesChannelId}/pending-refunds` | Orders with completed refunds awaiting receipt. Requires companion 0.1.12 and the same method filter and pagination. |
| `GET /channels/{salesChannelId}/order-overview` | Order numbers, counts and confirmation references, with `status`, `limit` and a `before` cursor for older entries. |
| `POST /orders/{orderId}/queue` | Queue an existing order for its enabled channel. `salesChannelId` optionally checks the expected channel before queueing. |
| `GET /orders/{orderId}` | Read queue entry and mapped PlentyONE order ID |
| `GET /orders/{orderId}/legacy-reference` | Read an unambiguous original receipt from the preserved Shopware connector table. Requires companion 0.1.18. |
| `PUT /orders/{orderId}/legacy-reference` | Confirm a verified historical order reference while preserving the original Shopware order and any existing matching receipt. Requires companion 0.1.18. |
| `PUT /orders/{orderId}/confirm` | Confirm a transferred order with its `plentyOrderId` string |
| `PUT /orders/{orderId}/payments/{transactionId}/confirm` | Store the receipt for a verified payment against the existing `plentyOrderId`. The same receipt can be confirmed again. |
| `PUT /orders/{orderId}/captures/{captureId}/confirm` | Store the receipt for a verified individual capture against the existing `plentyOrderId`. |
| `PUT /orders/{orderId}/refunds/{refundId}/confirm` | Store the receipt for a verified refund. Supply the original `plentyOrderId` and the matching `plentyCreditNoteId` as strings. |
| `PUT /orders/{orderId}/shipment` | Merge tracking numbers and apply the native delivery transition for a verified, previously transferred order. Requires companion 0.1.13. |
| `PUT /orders/{orderId}/status` | Apply an available Shopware order transition for a verified receipt. Requires companion 0.1.14. |
| `PUT /orders/{orderId}/delivery-status` | Apply an available Shopware cancellation or return transition to the sole, verified delivery of an order. Requires companion 0.1.14. |
| `PUT /orders/{orderId}/payment-status` | Reconcile the state of the verified transaction without creating captures or refunds. Requires companion 0.1.17. |
| `GET /orders/{orderId}/source-documents/{sourceId}` | Read the matching native document ID and stored PDF checksum. Requires companion 0.1.16. |
| `PUT /orders/{orderId}/source-documents/{sourceId}` | Attach an existing `application/pdf` file to the confirmed order. Requires companion 0.1.16. |
| `PUT /products/{productId}/catalogue-associations` | Apply the supplied category, property option, tag or sales-channel groups for a confirmed live product and a connector scope. Sales-channel visibility requires companion 0.1.19. |

Use the existing Shopware order read and update permissions. Queueing the
same order twice preserves a single entry. Repeat confirmation with the same
PlentyONE ID is safe. A different ID returns a conflict. The worker must only
confirm after it has verified the created PlentyONE order.

Run `node relay/order-preflight.mjs <draft-revision> <sales-channel-id>` with
the relay credentials to inspect up to 25 pending references. Enable
`jobs.orders` and configure the channel, origin, payment and shipping in the
draft. The preflight checks order shape and mappings. It returns IDs and
diagnostic codes, leaves the queue intact and never creates PlentyONE orders.

### Transfer open Shopware orders

Set `orderImport.locationId`, `warehouseId`, `statusId` and `currency` in the
PlentyONE configuration. Activate the order job and configure the sales
channel, order origin, payment method and shipping profile mappings. The
bookkeeping location must belong to the selected client. Its country must
match both addresses. The transfer handles open orders in the system currency
with gross prices, a single delivery,
standard product lines, shipping costs and promotion or easy-coupon discounts
with one VAT rate per discount. Discounts spanning several VAT rates stay
queued with a diagnostic code, as do other unsupported orders.

In **Zahlungsarten**, enable **Bezahlte Transaktionen übernehmen** for a
payment mapping to record a payment with an open order. Via REST and MCP
this is `importPaid: true` on the payment mapping. The transaction must be
fully paid and exactly match the order total. The relay uses the current
PlentyONE booking time and stores a stable Shopware transaction reference.
Existing conflicting payments and changes in the source transaction block
the import. Companion 0.1.9 also exposes fully paid transactions on orders
that were already transferred. On the next order-job run, the relay checks
the existing PlentyONE order against its Shopware reference, client, order
origin, currency, total and payment method before recording the payment.
The Shopware overview shows when the transfer was confirmed. The MCP tool
`shopware_pending_order_payments` uses the same queue.

A paid-payment mapping can select **Anbieterreferenz übernehmen** for Amazon
Pay, Klarna, Mollie, PayPal or Stripe. REST and MCP configure this with
`providerReferenceType`. The relay copies the provider identifier from the
Shopware transaction or order to the PlentyONE reference and booking-text
properties. It continues to use its own transaction identifier for repeatable
booking. An enabled mapping requires a valid provider identifier. Conflicting
or missing references leave the item available for review. Existing confirmed
Shopware queue receipts stay confirmed when the setting changes.

For the optional legacy Amazon Pay handoff, enable **Amazon-Pay-Referenzen
übermitteln** and select Amazon Pay as the provider reference of the payment
mapping. Add **Amazon-Pay-Referenz übermitteln** to the PlentyONE order Flow,
or queue `amazonPayReference` through REST or MCP. Provide
`PLENTY_AMAZON_PAY_CALLBACK_URL` with the approved HTTPS receiver ending in
`/amazon-shopware-connect` and `PLENTY_AMAZON_PAY_CALLBACK_KEY` in the relay's
secret configuration. The relay checks the order, provider reference and
booked payments before forwarding the compatibility payload. It records
successful HTTP deliveries in `PLENTY_ORDER_JOURNAL`. If delivery is uncertain,
check the receiving service before retrying. This handoff requires an existing
receiver and its key.

For Shopware payment methods that save individual provider captures, enable
**Einzelne Einzüge und Teilzahlungen übernehmen** (`importCaptures: true`) on
the mapping and install companion 0.1.11 or later. Each completed capture is
matched by its own reference. The relay checks all linked payments and the
order balance before acknowledging the captures. The MCP tools
`shopware_pending_order_captures` and `shopware_order_payment_evidence` show
pending work and the source amounts in minor currency units. Refunds can be
inspected using this evidence.

For completed Shopware refunds, enable **Erstattungen zu vorhandenen
Gutschriften buchen** (`importRefunds: true`) on a capture-enabled mapping
and install companion 0.1.12 or later. Match each refund to an existing
PlentyONE credit note by setting the note's external order ID to
`ww-sw-refund-<Shopware refund ID>`. The MCP evidence tool returns the exact
value as `creditNoteExternalId`. The order worker checks the original sale,
its recorded capture, the credit note's origin and the amount before booking
a debit on the note. This payment record accounts for a refund the provider
has already completed. `shopware_pending_order_refunds` lists the pending orders.

Run `node relay/sync-order-addresses.mjs <connection-key> <sales-channel-id>
<shopware-order-id>` to review changes to the billing or shipping address of
an already transferred order. The preview reports the affected roles with no
address values. Append `--apply` to update the order through the active
connection. MCP offers `order_address_preview` and `order_address_apply`.
Apply uses the same durable `PLENTY_ORDER_JOURNAL` as the order worker.
The update is available for registered customers on open, unshipped orders
before documents have been created, starting ten minutes after import. It
creates an order-specific address snapshot, then verifies the updated relation.
An existing manually linked address or an adopted legacy reference requires
manual review. With companion 0.1.30, enable **Geänderte Bestellanschriften
aus Shopware übernehmen** (`importOrderAddressChanges: true`) to process
these changes during scheduled order runs. Shopware assigns a version to each
address update and moves the entry out of the queue after the worker reads the
updated order back in PlentyONE. The MCP tool `shopware_pending_order_address_changes`
shows the queued order IDs and source versions.

When a customer changes the payment method of an already transferred order,
use `order_payment_method_preview` and `order_payment_method_apply` in MCP.
The relay verifies the current Shopware transaction, both payment mappings,
the confirmed PlentyONE order and the matching order total. It updates that
order's payment method only while the order remains unpaid, unlocked and
without shipments or documents. The operation changes the method field and
leaves accounting entries untouched.
With companion 0.1.31, enable **Geänderte Zahlungsarten für unbezahlte
Aufträge übernehmen** (`importOrderPaymentMethodChanges: true`) to process
these changes during scheduled order runs. The worker checks the source
version and acknowledges it after reading the destination method back.
`shopware_pending_order_payment_method_changes` reads the queue in MCP.

Under **Bestellstatus und Stornos abgleichen**, configure the three status IDs
for **Stornos aus Shopware übernehmen** (`orderCancellationImport`). With
companion 0.1.32 or later and the **Bestellungen** job enabled, the worker
imports cancellations for confirmed Shopware orders up to the configured
PlentyONE status. It uses `customerStatusId` below status 5 and
`fallbackStatusId` from 5 through `maxStatusId`. Booked dispatch, a higher
status, or an already recorded cancellation leaves the PlentyONE order as it
is. Shopware tracks the actual cancellation transition, so editing a cancelled
order does not requeue it. Use `shopware_pending_order_cancellations` to view
pending changes and `order_cancellation_preview` for one linked order in MCP.

For shipping confirmation, enable **Versandstatus und Sendungsnummern an
Shopware übertragen** (`exportShipments: true`) in the released connection,
enable the **Bestellungen** job, and install companion 0.1.13 or later. In
**Automatisierung → Flow Studio**, use the **Warenausgang gebucht** trigger,
filter to the corresponding order origins, and select **Versand an Shopware
übertragen** from **Plugins (Legacy)**. The same action can also be used in an
existing event procedure. See the [PlentyONE action documentation](https://knowledge.plentyone.com/de-de/manual/main/automatisierung/plentyflow-aktionen-verwenden.html).
You can also queue a sales or delivery order by its PlentyONE ID in
**Automatisierung**, with `shipment_enqueue` in MCP, or via the connector REST
API. The next order run verifies the booked dispatch and the original order
receipt before changing Shopware. A dispatched child delivery marks the sole
Shopware delivery partially shipped until the sale has its own completed date.
Existing tracking numbers are retained. Orders with multiple Shopware deliveries
require a manual check and appear in the run diagnostics.

For other order and delivery statuses, configure **Status an Shopware melden**
and install companion 0.1.14 or later. Each entry in `orderStatusExports` links
one action to the PlentyONE status ID that enables it. Available actions are
`process`, `complete`, `cancel`, `cancelDelivery`, and `returnDelivery`.
Use the corresponding action from **Plugins (Legacy)** in Flow Studio on a
status change, with the matching status and order origin. Delivery returns
take a PlentyONE return order linked to the original sale. The relay checks
the current source status before any write, only uses available transitions,
and never issues a payment or refund from these actions. Use **Automatisierung**,
`order_status_enqueue` in MCP, or `POST /connections/{connectionKey}/order-status-updates`
for an explicit retry. The corresponding GET route and `order_status_list`
show pending updates for a single sales channel.

For payment methods managed in PlentyONE, enable **Zahlungsstatus aus
PlentyONE an Shopware melden** on the payment mapping (`exportPaymentStatus`)
and install companion 0.1.17 or later. Each Shopware payment method has one
direction for syncing payment data. In Flow Studio, select **Zahlungsstatus**
with **Vollständig** and **Teilzahlung** for collection. For a credit note,
invoke the action once the refund has been booked, for example on the
configured **Gutschrift ausgezahlt** order status. In both flows use the
action **Zahlungsstatus an Shopware übertragen**. The manual action
**Zahlungsstatus abgleichen** and the REST/MCP `order_status_enqueue` action
`payment` use the same queue. The relay checks the order total, booked
payments and linked credit notes. It applies the available Shopware status
transition for the sole transaction. Transactions with Shopware capture
records stay under the payment provider's control. The connector updates
status only, while booking, capture and refund execution remain in the
payment system that owns the transaction.

In **Belege an Shopware übertragen**, enable the existing PlentyONE document
types to copy to Shopware. The REST and MCP configuration uses
`orderDocumentExports` with `invoice`, `delivery_note`, `credit_note`, or
`reversal_document`. Install companion 0.1.16 or later. In Flow Studio, select
**Dokument erstellt**, choose the matching document type and the corresponding
Webwikinger action in **Plugins (Legacy)**. Filter to the originating channels.
You can also queue an exact PlentyONE order and document ID in **Automatisierung**,
with MCP `order_document_enqueue` or the `/order-documents` connector endpoint.
The next order run copies the original PDF after verifying the source order
and transfer receipt. A cancellation invoice waits for the invoice named by
the PlentyONE cancellation relation. The order run confirms the copy after
reading back its checksum. Repeated requests keep the original file.

Use the relay credentials to run
`node relay/order-import.mjs <draft-revision> <sales-channel-id>` for a detailed
read-only check. Once the draft is released, use
`node relay/order-import.mjs --connection=<key> <sales-channel-id> --apply`
to target its current active revision. With `--apply`, set
`PLENTY_ORDER_JOURNAL` to an absolute path on durable storage. Use the same
file for all invocations of the importer on that relay. The journal stores
references and step results. An uncertain creation is reconciled via the
external reference on a later run. Without a verified remote result it
remains blocked for review. The Shopware queue is confirmed after a successful
PlentyONE readback of the order, mappings, quantities, discounts, addresses
and total. For a paid transfer it also checks the payment reference, order
relation and paid amount. If the payment creation response is lost before
the receipt ID is known, the relay blocks another creation for review.

The order relay requires Node.js 24 and its built-in SQLite module. The
integration tests simulate the PlentyONE write path, including an interrupted
order response. A live PlentyONE order still needs acceptance in a suitable
test environment.

## MCP

`cd mcp && npm ci` installs the MCP adapter. Start it with
`node /absolute/path/to/mcp/server.mjs` as a stdio server from your MCP client.
Set `PLENTY_CONNECTOR_URL` to the HTTPS origin of the PlentyONE system and
provide a current OAuth token as `PLENTY_CONNECTOR_TOKEN` through the client's
secret configuration. The tools cover setup preview, save, get, list and
catalogue template discovery and preview, completed run history and setup
reference data.

Set `SHOPWARE_CONNECTOR_URL` and provide an integration key and secret or a
current `SHOPWARE_ACCESS_TOKEN` to expose `setup_shopware_reference_data`.
The same connection enables `shopware_order_overview` and
`shopware_queue_order` for the order queue. For a private LAN test target
using HTTP, set `SHOPWARE_ALLOW_PRIVATE_HTTP=1` on the local MCP process.

## Development

Run `php tests/domain.php` for normalization, revision and image work tests.
Run `node tests/order-import.mjs` for order planning and write recovery.
Run `node tests/price-stock.mjs` for targeted product updates and no-change runs.
Run `php tests/contextual-prices.php` for PlentyONE sale-price selection and fallback.
Run `php tests/advanced-prices.php` for rule price planning and quantity ranges.
Run `php tests/variant-options.php` for native variation attribute mappings.
Run `node tests/image-sync.mjs` for durable image work and ownership checks.
Use `node --check ui/setup.js` and `node --check mcp/server.mjs` to check the
browser-side code and MCP adapter respectively. PlentyONE's full plugin build
is required to validate the platform integrations.

The source is licensed under GNU GPL version 3. See [LICENSE](LICENSE).

## Catalogue and local Shopware relay

The plugin registers **shopware-products** as a PlentyONE catalogue template.
Map the variation ID, number, name, stock, tax ID, gross and net price. A
variant also needs its main variation ID and the target Shopware option IDs.
The saved draft must reference the catalogue and its tax mappings.

Optional field groups cover identification and SEO, availability and purchase
quantities, and dimensions and packaging. Map `plentyManufacturerId`,
`plentyAvailabilityId` and `plentyUnitId` when the corresponding connection
mappings are ready. The `plentyUnitId` source is the unit ID, not the variation's
unit combination ID. `weightGrams` is converted to kilograms, and width,
height and length stay in millimetres. A mapped maximum purchase of zero clears
the product's own limit. Shopware inheritance applies to variants. Blank
optional fields leave the existing Shopware values intact.
Invalid values and missing target mappings appear in the preview and in the
catalogue error list. Stock and base-price runs keep their existing field scope.

For category, property and tag export, deploy Shopware companion `0.1.6` and
use the current relay. Configure `category`, `propertyOption` and `tag`
mappings in the connection. In the native catalogue, map `plentyCategoryIds`,
`plentyPropertySelectionIds` and `plentyTagIds` to the corresponding IDs. The
fields accept a single ID, a comma-separated list or a JSON array with up to
100 source IDs. Look up property selection names on PlentyONE by property ID.
An unmapped or blank field preserves the entire group. A mapped literal `[]`
clears the links owned by the connector. A populated field with a missing
mapping blocks the product in the preview. The relay applies these three
groups only for an active connection revision. Links already present in
Shopware when first observed are preserved as unmanaged links. A conflict with
another connector scope is reported before changing any of the requested groups.
The Shopware companion stores ownership in its own database so a repeat run or
a hostname change on the same installation can use the existing records.

The connection also accepts `dynamicProperties` for free-text and numeric
variation properties. Look up their PlentyONE property IDs under the reference
data, then set the source language and map each exact value to a Shopware option.
With an existing Shopware group ID, the relay can also reuse or create a named
option in that group. With `createShopwareGroup: true`, leave the group ID empty.
The first unmapped export creates a dedicated group for this connection and
property, using its PlentyONE names in the available Shopware languages.
Explicit value mappings take priority in either mode. The preview identifies
missing mappings by property ID and value. Map `plentyPropertySelectionIds`
for these catalogues, using the literal `[]` when there are no fixed selections.
This declares the scope of connector-owned property links. The relay retains
links managed in Shopware. The configured source language supplies the base
option name. For single textual values, newly created options also take
unambiguous translations for Shopware's available additional languages. Existing
connector-created options can gain missing translations. Reused manual options
keep their existing labels. Conflicting translations are reported in the run.

Enable `exportCrossSelling` in the connection to export PlentyONE accessories,
replacement parts, similar products and bundles. Shopware companion `0.1.7`
or later reconciles up to 100 target products per type in connector-owned
groups on the main product. The relay resolves target main variations using
the current product mappings and processes the groups after all product
pages have been written. Excluded targets are skipped. Missing targets are
reported in the catalogue issues and can be retried after the target product
is present. Manual Shopware groups and manually added links are retained.
Disabling the setting stops synchronization of the existing groups.

To create a catalogue for a new connection, save its draft and use **Produktkatalog anlegen**.
Choose the product text language, stock warehouse and optional item ID or market
filters. The review shows the proposed native field sources. If your draft uses
contextual prices, it needs no catalogue price fields. Otherwise supply both
`priceGross` and `priceNet` sources, or add them in the PlentyONE catalogue editor
before running a product export. An optional JSON file can override or extend
the proposed mappings. Its keys are destination fields and its values are
arrays of native source objects. The API and MCP accept that same object as
`mappings`.

For automation, call `catalogue_setup_preview` and `catalogue_setup_apply`
in MCP, or the two catalogue setup routes above. For example, submit
`{"language":"de","warehouseId":0,"itemIds":[123]}` to the preview and submit
the same recipe with the returned `reviewId` to apply. Open the returned
`linkedRevision` and check its catalogue data before release. The catalogue stays
inactive. Reapplying the same recipe reuses its catalogue and linked revision.
Existing conflicting filters and field assignments have to be reviewed in the
native catalogue before a retry.

For direct use of the native PlentyONE API, get the ID and available group keys from
`/catalogue/template`. Send the ID as `template` with `name` and `active: false` to
`POST /rest/catalogs/catalogs`. Read the new catalogue's `/content`, add the
desired sources under `mappings.<group>.fields`, and write the content back
with `PUT`. The item selection filter is an entry in `filters` with
`key: "itemHasIds"` and the item IDs as a comma-separated `values` string.
Read the saved content and preview the connector's saved draft before applying
any Shopware writes. The setup UI can run this catalogue preview from a saved
draft.

`GET /setup/drafts/{revision}/catalogue-preview` reports up to 25 export rows.
Pass `currencyId` to also receive prepared product payloads. Request a native
PlentyONE batch with `page`, or use `--page=N` in the relay. The response has
`nextPage` when more catalogue rows are available, and `null` once the export
has reached its end. The current SDK iterator reads preceding batches when
requesting a later page. Released catalogue, price and stock, image and
reference-data runs read ahead by up to eight native pages at a time and
cache the raw rows for 15 minutes under that run's revision and catalogue
definition. Page contents and boundaries still come from PlentyONE. On a
cache miss the connector reads the requested page from the SDK. It stops
the run if the catalogue definition changes between pages.

The relay output includes `cataloguePaging` with `nativePagesRead`
and `cachedPages` when read-ahead is available. Set
`PLENTY_CATALOGUE_READ_AHEAD=0` to use the previous page-by-page reads.
API and MCP callers can opt in by passing a fresh 32-character hexadecimal
`catalogueReadKey` on page 1 and the returned
`catalogueRead.fingerprint` as `catalogueReadFingerprint` on later pages,
along with the same key.

`node relay/run-plan.mjs <revision>` previews the plan. A deliberate run with
`--apply` writes this batch and reads each product back to confirm it. Set
`PLENTY_CONNECTOR_URL`, `PLENTY_CONNECTOR_TOKEN`, `SHOPWARE_CONNECTOR_URL` and
`SHOPWARE_CURRENCY_ID` in the runner environment. Use a Shopware integration
key and secret in `SHOPWARE_INTEGRATION_KEY` and `SHOPWARE_INTEGRATION_SECRET`,
or set `SHOPWARE_ACCESS_TOKEN` for a short test. The configured Shopware URL
must match a saved draft that specifies a URL. For a LAN relay draft with no
URL, set `SHOPWARE_CONNECTOR_CONNECTION_KEY` to its connection key and set the
private target in `SHOPWARE_CONNECTOR_URL` on the relay host. A direct
connection uses HTTPS.

Pass `--images` to include eligible image metadata in the plan. Enable the
image job in the draft and set `PLENTY_MEDIA_ORIGINS` to a comma-separated
list of trusted HTTPS media origins. When `--apply` is also present, the
relay downloads and attaches each image after confirming the product in
Shopware. Failed product writes leave those images waiting in the run report.
For main-variation copy pairs, the journal tracks the same image need for both
Shopware IDs. The relay accepts JPEG, PNG and WebP files. Some native PlentyONE
image URLs redirect through media services. Add every HTTPS origin in the
chain to `PLENTY_MEDIA_ORIGINS`. The relay follows up to four redirects and
checks each destination before requesting it.
Use the `default` entry in `mappings.mediaFolder` to choose a Shopware media
folder for catalogue images.

Set `PLENTY_IMAGE_JOURNAL` to an absolute, durable SQLite path on the relay
to keep the image queue and confirmed attachment ownership across runs. With
the journal configured, image writes require the active revision. The relay
records image needs before the product write and waits for the matching
Shopware product ID and number before downloading files. An incomplete
PlentyONE image response cannot remove an existing assignment.

Under **Produktbilder**, **Artikelbilder übernehmen, wenn die Variante keine
eigenen Bilder hat** enables item-level fallback for a variant with no linked
images, including images linked to other variants. By default, only the main
variation can fall back to unlinked item images. **Bildfreigaben beim Export
ignorieren** includes images outside the configured client or origins. These
settings can be applied independently and are off by default. REST and MCP
setup accept `fallbackToAllItemImages` and `ignoreProductImageAvailability`.
The legacy settings review can carry over either option into the new draft.

Run `node relay/run-released.mjs --apply --images-only` for a separate media
run against the active draft. This mode requires the same journal and can
process a pending list without rewriting product fields. To inspect waiting,
ready, failed, confirmed or pending-detachment entries, run
`node relay/image-queue.mjs [--page=N]` with the same PlentyONE and Shopware
origins and connection key.

On PlentyONE 0.2.88 or later, the relay also reports the image IDs and states
from the durable journal after each processed catalogue page. Under
**Bilderwarteschlange**, filter by variant or state and open any associated
catalogue errors. The last report time shows when the image job observed the
current released revision. **Bilder erneut einplanen** starts the existing
image-only retry for the selected variant. The job still verifies the
Shopware product and its article number before downloading anything. REST
offers `GET /connections/{connectionKey}/image-queue` and
`POST /connections/{connectionKey}/image-queue/retries`. MCP offers
`image_queue_list` and `image_queue_retry`. The report contains IDs, states
and error codes. Source URLs and attachment ownership stay in the relay
journal. **Gemeldeter Bildstatus** removes the published view during
connection cleanup.

After confirming the desired images, the relay detaches obsolete assignments
whose ownership it recorded. It preserves manually assigned covers and
leaves the media files in Shopware. The first run with a new journal starts
from the current source list and records successfully confirmed attachments.

Use `--apply --record-run` to store the finished run in PlentyONE. The UI
shows the latest runs for the selected connection and MCP exposes them through
`sync_list_runs`. Reports distinguish catalogues without matches, completed
runs, partially completed runs and failed runs.

### Catalogue diagnostics

Scheduled runs and manual runs with `--apply --record-run` publish row-level
diagnostics to PlentyONE. The **Katalogfehler** panel lists them by connection,
with open issues first and the most recently seen first within each state. A
successful observation resolves an existing issue for the same product, job
and step. Errors from earlier connector versions stay in their original store.
The new issue records keep the technical code and relevant IDs. A pending
image without an exportable target remains in the relay journal.

The issue list accepts `state`, `job`, `phase`, `severity`, `variationId`,
`productNumber`, the primary `reason`, `since` and `until`. Dates are Unix
seconds. For deletion, send either selected `ids` or an explicit `filters`
object to `delete-preview`. An empty filters object selects every record
within that connection. Send the same selection and the returned
`confirmation` to `delete` after reviewing the count. If matching records
have changed, the API returns `409` and requires a fresh preview. Deleting
records leaves products and run history intact. A later run can report a
recurring error again. MCP exposes the same operations through
`catalogue_list_issues`, `catalogue_preview_issue_deletion` and
`catalogue_delete_issues`.

### Retry selected catalogue issues

Select up to 25 open issues from one job in **Katalogfehler**, then choose
**Ausgewählte erneut versuchen**. The connection must have a released revision
with that job enabled. **Wiederholungen** shows the result for each requested
variant. Preview and deletion of the issue list are separate actions.

The relay takes one queued request per invocation of
`node relay/run-catalogue-retry.mjs --apply`, using the same account, connection,
target and job-specific configuration as the scheduled sync. Poll this command
from the relay scheduler and use the same per-connection lock as the full
exports. Catalogue retries still need `SHOPWARE_CURRENCY_ID`. Image retries use
the configured source origins and image journal. The relay reads the current
catalogue export and writes only the selected variation payloads. A variant
missing from the export, an excluded variant and an image waiting for its
product each have their own outcome. The completion record links to the run
history by run ID.

In REST and the MCP tool `catalogue_enqueue_retry`, provide the selected
`issueIds` and a client-generated 32-character hexadecimal `requestKey`.
Reuse that key to recover the existing request after a missing response.
`catalogue_list_retries` reads the last requests. A different configuration
release or a pause and resume invalidates the previously queued revision.
A worker claims a renewable lease and must still hold it before writing.

### Run the job scheduler

Open **Automatisierung** for a saved connection. Set an interval in minutes
for products, prices and stock, images or orders. The first recurring start
is due after one interval. A manual start is eligible on the next poll and
resets the cadence when the job has an interval. Pausing an interval leaves
manual starts available. Pausing the connection or changing its released
revision invalidates work bound to the previous release.

Run `node relay/run-automation.mjs --apply` periodically with the same PlentyONE
and Shopware connection credentials as the other relay commands. One invocation
claims one due job and links its result to the corresponding run report.
When no regular job is due, it checks for a queued catalogue retry. The product
schedule handles products only. The image schedule handles media and uses the
image journal. For orders, the worker requires both `PLENTY_SCHEDULE_ORDER_WRITES=1`
and `PLENTY_ORDER_JOURNAL`. It processes only the sales channels in the
released configuration. The order run report shows the total number blocked
and explains the first 25 failures with their Shopware order IDs. The REST
report includes the same IDs and diagnostic codes, without checkout details.

Use one scheduler entry per connection. Share a process lock when invoking
standalone commands alongside that scheduler.

The Linux templates in `ops/systemd` poll once a minute after the previous invocation.
Install the checkout at `/opt/webwikinger-plentyone-shopware-connector` or adjust
`WorkingDirectory`, and install the two units in `/etc/systemd/system`. Use a
service account named `webwikinger-shopware` and provide Node.js 22.13 or more
recent where image or order journals use `node:sqlite`. Put connection-specific
settings in `/etc/webwikinger-shopware/<connection-key>.env` with restricted access.
The service provides the connection key and an image-journal path.

```sh
sudo systemctl daemon-reload
sudo systemctl enable --now 'webwikinger-shopware@<connection-key>.timer'
systemctl status 'webwikinger-shopware@<connection-key>.timer'
```

In REST and MCP, read the current job `version` and send it as `expectedVersion`
when configuring an interval or scheduling a manual start. For the latter,
reuse the same `requestKey` if a response was lost. MCP exposes
`automation_status`, `automation_configure` and `automation_start`. The
automation screen shows the last relay contact, next due time and per-job
outcomes.

For products, images and prices, the latest run shows whether the source
returned no rows, the incremental window contained no changes, rows were
skipped, or validation or transfer failed. The image job distinguishes work
waiting for a Shopware product from failed media transfers. The run history
retains the most frequent observations grouped by phase and code. Previously
recorded counts still provide a diagnosis for older runs. The relay contact
is marked delayed after three minutes and shows the measured age, so operators
can compare it with their configured polling interval. The same information is
available through REST and MCP `automation_status`, `sync_list_runs`, and
`sync_get_run`.

Release or pause the saved configuration in the UI, through REST or over
MCP. Scheduled invocations can use `--apply --require-active` to check the
released revision before starting. Pausing blocks new guarded runs. Use the
current state version when changing an existing connection.

### Change the address of an existing Shopware installation

Install Shopware companion version 0.1.2 or newer. Keep the two addresses
reachable during verification. Pause the existing connection and let its
active jobs finish. In **Shopware-Adresse wechseln**, prepare the new address.
For REST and MCP planning, include the current `expectedStateVersion`.

Configure the relay for that connection with its existing
`SHOPWARE_CONNECTOR_URL` and credentials. Set `SHOPWARE_NEXT_URL` and separately
provide `SHOPWARE_NEXT_INTEGRATION_KEY` and `SHOPWARE_NEXT_INTEGRATION_SECRET`
or a current `SHOPWARE_NEXT_ACCESS_TOKEN` for the new address. Run
`node relay/verify-domain-change.mjs`, or use `domain_change_verify` on an MCP
instance that has these settings. Both addresses must return the same
installation identity and a freshly written proof from one Shopware database.
The verifier then checks configured channels, payments, shipping, taxes, customer
groups, media folders, currency and manually mapped products at the new address.

Review the verification and adopt the address within 15 minutes. The resulting
revision remains paused and retains the connection key, configuration, job
history and media journal scope. Point the regular relay settings at the new
address, then release the new revision. Later writes verify the pinned Shopware
installation again. To roll back, plan a switch to the prior address and repeat
verification. An independent staging or production installation uses its own
connection key and a separate migration.

### Detach a connection and clean up its PlentyONE data

Pause a released connection and let its active jobs finish. In **Verbindung
und Connector-Daten verwalten**, load the connection key and detach it.
A connection that has only been saved as a draft can be detached directly.
Detaching preserves its data. **Getrennte Verbindung wiederherstellen**
returns a previously released connection to the paused state and a draft-only
connection to draft-only.

Cleanup is a separate action. Select configuration and mappings, catalogue
errors, retries or run history, then review the per-table counts. Enter the
displayed connection key to confirm deletion. The API uses the same
`planId` and `confirmConnectionKey`. If a table fails, the status names it.
Resume with the same plan and confirmation. Deleting configuration also
removes the stored job settings and address-change metadata. A minimal
retired status and cleanup receipt protect against delayed work and record
the result for that key. Use a new key for a new connection.

The cleanup covers records owned by this connector in PlentyONE. Shopware
and PlentyONE business objects, Shopware queues, relay journals and externally
stored credentials have their own lifecycle. Historical catalogue receipt
hashes created before ownership was recorded remain outside a per-connection
cleanup unless an authenticated replay associates them with that connection.
The MCP tools are `connection_maintenance_status`,
`connection_detach_or_restore`, `connection_cleanup_preview` and
`connection_cleanup_apply`.

Run `node relay/run-released.mjs --apply` from the external scheduler for a
connection. It reads the released revision, walks the native catalogue pages,
applies that configuration and stores one combined report in PlentyONE. Set
`SHOPWARE_CONNECTOR_CONNECTION_KEY` and the same PlentyONE and Shopware
credentials as for `run-plan.mjs`. Schedule one worker per connection. On a
Linux relay, `flock -n` can prevent overlaps when a run takes longer than its
interval. The PlentyONE account needs the backend plugin set that contains
the connector. Give the scheduler a current `PLENTY_CONNECTOR_TOKEN` or
set `PLENTY_CONNECTOR_USERNAME` and `PLENTY_CONNECTOR_PASSWORD` through its
secret configuration so each invocation can obtain a fresh session.

### Export new and changed products

Enable `incrementalProducts` on a draft with the Products job and release it.
The scheduled Products job and `node relay/run-released.mjs --apply --products-only`
both use the native PlentyONE catalogue update filter. The first run reads the
full catalogue. Later runs use the start of the last successful run with a
two-minute overlap. The connector keeps this checkpoint in PlentyONE by
connection revision, catalogue definition and Shopware installation. Partial,
failed and interrupted runs leave the checkpoint at its previous position.
The schedule runs a full catalogue export again after 24 hours, so changes
that did not update a variation's timestamp can still be picked up. A change to
the released configuration, the catalogue definition or the Shopware installation
starts a new full export. Use `--products-only --full` to run a full export
immediately. A separate Images or Prices and Stock job keeps its own scope.
The option requires the Shopware companion and is off on existing drafts.
The run history, REST route and `catalogue_checkpoint` MCP tool expose the
chosen export window.

Under **Sichtbarkeit in Shopware**, enable **Hauptartikel bei mindestens einer
aktiven Variante aktivieren** (`activateMainWithActiveVariants`) to keep a
Shopware parent active while at least one of its PlentyONE variants is active.
Include the main variation in the catalogue. The relay uses a full product
run with this setting so a status change on a child is also reflected on its
parent. The legacy settings review can carry over `variation_overwrite`.

Enable `exportMainVariationCopies` to represent PlentyONE main variations that
have attributes as a Shopware parent with the `_COPY` suffix and a child with
the original SKU. Map the source attribute options as you would for other
variants. The product, price, stock, image and translation jobs use the same
pair. Canonical SEO paths remain on the parent. The relay checks both Shopware
IDs, numbers and their relationship before applying a pair.

### Export product custom fields

Map `productCustomFields` in the main catalogue to a JSON object with the target
Shopware field names. The product job updates those fields in the Shopware system
language. Use strings, numbers, booleans, nulls or lists of those values. Existing
keys outside the mapping stay in place. Configure Shopware custom field
definitions and product assignment for fields you want visible in Administration.
Use the translation catalogue's `translationCustomFields` for other languages.

For Shopware media field definitions, map `productFileFields` to a JSON object
with the field names and HTTPS source URLs. A PlentyONE file property path such
as `123/manual.pdf` uses the tenant CDN base from `PLENTY_PRODUCT_FILE_BASE_URL`.
The relay downloads PDFs and supported product image formats only from
`PLENTY_MEDIA_ORIGINS` and attaches confirmed Shopware media IDs to the fields.
The optional `productFiles` entry in `mappings.mediaFolder` overrides `default`.
An explicit `null` clears the field value. Previously uploaded media remain
available for other references. Reused content shares a media ID within the
connection and media folder. The legacy settings review can carry over the
file-property media folder as `productFiles`.

### Export product translations

Assign a native catalogue to each additional Shopware language in **Übersetzungskataloge**.
Use **Produktkatalog anlegen** with the PlentyONE text language and the Shopware
language ID to create and link an inactive translation catalogue. The optional
`shopwareLanguageId` input does the same via `catalogue_setup_preview` and
`catalogue_setup_apply`. The link is stored in the unpublished draft under
`translationCatalogues` and leaves the main product catalogue in place.

The translation catalogue uses the variation ID and product number to confirm
an existing Shopware product. Map the desired `name`, `description`, `metaTitle`,
`metaDescription`, `keywords`, `customSearchKeywords`, `packUnit`, `packUnitPlural`
and `translationCustomFields`. Use comma-separated values for search keywords
or a list from the source. `translationCustomFields` takes a JSON object with
scalar values or lists of scalar values. The relay preserves unmapped text and
unrelated existing custom fields. Shopware's native HTML preview determines the
stored description, so unchanged sanitized descriptions need no repeat write.
The job reports products that still need to be created by the product job.

For inspection use `catalogue_translation_preview` in MCP or the REST preview
route. Release the draft and set a schedule or start **Produktübersetzungen**
in the automation panel. The same worker can run directly with
`node relay/run-translations.mjs --apply`. The report records the selected
language, affected variation and reason when a translation fails.

### Export canonical product paths

Map `seoPath` to a relative path such as `kategorie/artikel` in the main
catalogue and, where needed, in each translation catalogue. The product job uses
the Shopware system language. The translation job uses its configured Shopware
language. The path is sent only to storefront sales channels assigned to the
variation's PlentyONE markets. The Shopware product must be assigned to that
channel and the channel must support the target language.

Use Shopware companion 0.1.29 or newer. It keeps previous paths as historical
URLs, marks the new path as connector-managed and blocks paths belonging to a
different entity. A manually changed path is reported as a conflict. Removing a
catalogue mapping stops future updates for that field and leaves saved URLs in
Shopware. Use the catalogue preview and the run results to check the scope.

### Refresh prices and stock independently

Enable `jobs.stocks`, `jobs.prices` or both on the connection. For prices,
use the contextual sale-price lookup below or set `priceCurrencyId` to the
Shopware currency represented by the mapped gross and net catalogue fields.
The stock job uses the mapped catalogue stock,
replacing negative net quantities with zero.

Preview with `node relay/run-plan.mjs <draft-revision> --price-stock`. After
releasing the draft, run `node relay/run-released.mjs --apply --price-stock`
on the schedule for price and stock changes. It updates existing products
whose ID and number match the catalogue. It keeps other currencies and
leaves inherited prices for review. Unchanged products are confirmed without
a write. The run log distinguishes this job from a full catalogue run.

Use the same scheduler lock for the full catalogue and price/stock invocations
for one connection. Stock and prices are still read via the native catalogue
selection and its existing pagination.

### Resolve PlentyONE sale prices by country and order origin

In the setup UI under **Verkaufspreise aus PlentyONE**, add an ordered rule
for every currency to manage. The equivalent REST and MCP configuration
uses the `priceContexts` array with `shopwareSalesChannelId`, `countryCode`,
`currencyCode`, and `shopwareCurrencyId`. Set up the sales channel's
PlentyONE order origin in `channelAssignments` first. The lookup also uses
the configured PlentyONE client and a quantity of one.

For each destination currency, the first rule with an applicable base price
wins. Its higher recommended retail price becomes the Shopware list price.
When the matching rule has no higher recommendation, the previous list price
for that currency is cleared. Other currencies and their prices are retained.
A lowest gross and net price returned by PlentyONE is transferred to
Shopware's lowest-price field for the corresponding currency.
A missing or invalid PlentyONE base price is reported for that currency and
blocks the product row before any change in Shopware. The relay checks the
destination currency IDs against Shopware's ISO currency codes.

The full product run and the price-only run use these rules when present.
The rules replace the mapped gross and net price fields for those runs and
remove the need for `SHOPWARE_CURRENCY_ID` in the full product run. Use the
Shopware system currency when creating a product that requires a base price.

### Transfer rule prices and quantity tiers

Use the **Staffel- und Regelpreise** section and activate the price schedule
for this connection. The REST and MCP configuration key is `advancedPrices`.
Each entry pairs a Shopware `ruleId` and currency with a PlentyONE
`salesPriceId` and an optional `listPriceId`. Set `quantityEnd` for each
tier, or use `null` for an open upper bound. The first tier starts at one.
Prices assigned to the same rule and quantity range can cover several
currencies. Review the catalogue preview before releasing the draft.

The full product run and the price job transfer the resulting Shopware
advanced prices. A partial set of PlentyONE prices for a rule is reported
for the product so it can be reviewed before writing. The Shopware
companion 0.1.8 confirms each managed schedule by reading it after the
write. Overlapping manual or externally managed prices are reported as
conflicts. An enabled empty schedule removes the connection's own tiers
from products included in the run. Disable the option to leave schedules
as they currently are.

### Transfer purchase costs

Map both purchase-price fields in the product catalogue and set **Shopware-Währungs-ID
für Einkaufspreise** in the connection. The REST and MCP configuration key is
`purchasePriceCurrencyId`. The full product run writes the cost in that currency
and keeps other Shopware purchase prices. Two empty fields leave the value as it
is. If only one amount is available, the preview identifies the affected product.
The separate price and stock job continues to handle retail prices and stock.

## Migrate saved settings from the previous connector

Save a base draft for the destination connection in PlentyONE. Configure the
relay for that PlentyONE system and the destination Shopware installation with
the current companion installed. The old assistant remains available as a
read-only source through the PlentyONE API.

In **Alte Verbindungseinstellungen übernehmen**, load the old connections and
request a review for the open draft. The configured relay checks the source
and destination during its next normal `run-automation.mjs --apply` poll,
including when the PlentyONE draft has yet to be released. Choose the verified
rows and save the selection. The relay rechecks the review, and Terra opens the
resulting inactive draft. If the underlying data changed, request a new review.
This workflow requires PlentyONE 0.2.95. REST uses
`GET /legacy-settings/sources` and `/connections/{connectionKey}/legacy-settings`
with actions `preview` and `apply`. The queued MCP tools are
`legacy_settings_job_status`, `legacy_settings_job_preview` and
`legacy_settings_job_apply`. The direct CLI and MCP tools below also work
without waiting for a scheduled relay poll.

Select **Zusätzlich im Zielshop prüfen** to look for existing Shopware
categories, manufacturers, delivery times or units whose original Shopware
ID encodes the PlentyONE ID. The relay compares both systems' names, reports
duplicate candidates and keeps existing mappings. Category names are read
for the draft's PlentyONE client. Select verified rows to save their existing
Shopware IDs as mappings. Review each page before moving to the next one.
Use `scan: { "kind": "manufacturer" }` in REST or MCP, or
`--shopware-references=manufacturer` on the CLI. Pass the reported `nextCursor`
as `scan.after` or `--after=<cursor>` for another page. Use the same scan when
rechecking the direct CLI or MCP review. This option requires PlentyONE
0.2.97 and Shopware companion 0.1.40.

Run `node relay/legacy-settings-review.mjs --list` to find configuration IDs
with saved assistant data. Run
`node relay/legacy-settings-review.mjs <draft-revision> <legacy-configuration-id>`
to check one configuration. The report shows proposed sales-channel assignments,
payment and shipping methods, VAT groups, the product media folder, customer
classes, contextual prices and compatible job settings. Existing settings, missing IDs, ambiguous
matches and channel assignments for a different client are shown in the report.
The PlentyONE VAT group codes match the legacy assistant's A–F choices. The
Payment proposal requires the legacy method to have allowed the supported
open transaction state.

The `priceContext` proposals read the current default country and currency
of each verified Shopware sales channel. Select the corresponding channel
assignment when the draft does not contain it yet. The migration appends
selected price rules in the saved assistant order after the rules already
in the draft. Check that order when several channels use the same currency.

The `orderCancellationImport` proposal checks the legacy status limit and both
cancellation targets against the current PlentyONE order-status list. Review
and transfer all three values together. The saved draft retains its existing
job settings and must be released separately to enable the cancellation worker.

An `advancedPriceRule` proposal covers all quantity tiers of one legacy
Shopware rule. The preview checks the Shopware rule, the PlentyONE sale and
list-price IDs, and a single currency shared by the verified legacy sales
channels. If the channels or prices cannot be matched, the proposal stays
in the review report for manual resolution. Existing rule schedules in the
draft are preserved.

To save a reviewed subset, use `--apply-review review.json`. The JSON contains
the report's `reviewId` and an `ids` array with the selected records whose
status is `matched`. The relay rechecks the source and both systems before
saving. MCP exposes the same workflow through `legacy_settings_sources`,
`legacy_settings_preview` and `legacy_settings_save_review`. Open the resulting
draft in the PlentyONE **Shopware** setup to review the saved settings. The
source and Shopware only receive read operations. Applying the review saves
an inactive draft with the selected changes. Review the catalogue, order
rules and schedules separately before releasing.

## Migrate historical Shopware orders

In Shopware companion 0.1.41 and later, open **Bestellungen → PlentyONE-Übertragungen**,
select a sales channel and choose **Alte Bestellreferenzen**. The list shows
the preserved legacy receipts, conflicts and references already recorded in Shopware.
Select orders on a page and download their Shopware IDs for the review.
This list uses only Shopware data. The review below independently verifies
the matching order in PlentyONE before adoption.

The same listing is available via the MCP tool `shopware_legacy_order_candidates`
and the Shopware Admin API
`GET /api/_action/webwikinger-plenty/v1/channels/{salesChannelId}/legacy-order-candidates`.
Pass `nextCursor` as `before` to continue and `limit` to request up to 100 rows.
An empty result indicates a missing legacy receipt table only when
`sourceAvailable` is false. The endpoint requires the Shopware `order:read` ACL.

In PlentyONE 0.2.101 and later, open the released connection in Terra and
choose **Alte Bestellreferenzen übernehmen**. Import the JSON selection from
Shopware or paste the order IDs and pick the assigned channel. Queue
**Bestellreferenzen prüfen**. The configured relay returns one result per
order. For a first review, pause the connection so the relay can verify and
pin the Shopware installation using the configured credentials. Pause and preview again if the initial review ran
while it was active. Select verified rows and choose **Ausgewählte Referenzen
übernehmen**. The relay rechecks the subset before registering each reference
and displays per-order results. You can retry failed rows in the same paused
state. The work writes connector references only.

The same queue uses `GET /connections/{connectionKey}/legacy-order-review`
and `POST /connections/{connectionKey}/legacy-order-review/{preview|apply}`
under the connector REST prefix. Send the latest job's ID as `expectedJobId`
and the connection's `stateVersion` for preview. Use a unique hexadecimal
`requestKey` of 32 characters per command and reuse it for retries of that
command. MCP exposes `legacy_order_job_preview`, `legacy_order_job_status`
and `legacy_order_job_apply` for the same workflow.

Run `node relay/legacy-orders-review.mjs <connection-key> <sales-channel-id> <shopware-order-id> [...]`
or use the read-only MCP tool `legacy_orders_preview`. Supply up to 100 order
UUIDs for one sales channel. Use PlentyONE plugin 0.2.42 and Shopware companion
0.1.18 or later. Keep the original Shopware receipts when stopping the legacy
companion. They remain readable from its preserved table.

A verified match requires the original Shopware receipt, the same
PlentyONE client and referrer, a unique legacy external order number and
the same currency and gross total. An existing reference for the new
connector that points at a different order blocks the review. The report
contains identifiers, currency, gross amount in minor units and issues. It makes
no writes. Pause the new connection and run the preview in that state to obtain
its `reviewId`. Repeat the command with `--apply-review=<reviewId>` or use the MCP
tool `legacy_orders_apply_review` with the same selection and review ID. The
relay rechecks the match, saves the Shopware receipt and registers the reference
in the PlentyONE connector. If the second step fails, repeat the same review
while the connection remains paused. After the transfer is complete, release
the connection to resume its jobs.

Status, shipment and document jobs can use the migrated reference for future
events. Historical Shopware captures, payments and refunds are excluded from
automatic posting to PlentyONE. Reconcile those accounting records separately
before changing how the affected payment method is handled.

During a normal order import, an original receipt for the Shopware UUID or
a matching legacy order number for that client and referrer stops automatic
creation. Pause the old connector's order import before enabling the new
import, since the two workers cannot coordinate a concurrent first write.

## Migrate a legacy Shopware catalogue

Open **Alten Katalog übernehmen** in the PlentyONE Shopware setup, load the
legacy catalogues and review one source. You can narrow the source to selected
PlentyONE item IDs. The preview copies compatible field sources in their
original order, includes native variation and VAT identifiers, and reports
any filters and fields that need manual attention. Review the sale prices
before the first run. The old catalogue price fields are copied as purchase
prices. Complete a missing gross or net source and select the purchase currency
before enabling the purchase-cost transfer.
For variants, use **Verkaufskanäle und Zuordnungen → Variantenattribute**
to map each PlentyONE attribute value ID to a Shopware property-option ID.
In REST and MCP these are `mappings.variantOption` entries. The reference
lookup `variantOption` takes the PlentyONE attribute ID as its search term
and lists the IDs of its values. Set the catalogue's parent variation field.
Explicit Shopware option IDs supplied by the catalogue take precedence.
An unmapped attribute value blocks the affected variant and identifies the
missing value. The relay checks that the Shopware options belong to distinct
groups. For an existing variant linked by a manual product mapping, it
requires the stored options to match before updating its product fields.

Use **Variantenoptionen automatisch anlegen** for attributes whose new values
should be created during the product run. In REST and MCP set
`variantAttributeGroups` with `attributeId`, an optional `shopwareGroupId`
and an optional fallback `language`. If a group is specified, the run can
reuse a uniquely named option in that group. Otherwise the connector creates
a dedicated Shopware group. Explicit option mappings take priority. Managed
groups and options carry the names available in matching Shopware languages.
The preview shows the names and options that will be created before the
released run updates Shopware.

Apply the review to create a new inactive catalogue. The optional draft link
saves a new unpublished connection revision. Reapplying the same review
reuses the same catalogue and draft. A changed source requires a new preview.
The review rejects unsupported source filters and conflicts with a populated
destination. A narrowed item selection intersects with the source item filter.

The same flow is available over MCP as `legacy_catalogue_sources`,
`legacy_catalogue_preview` and `legacy_catalogue_apply_review`. For the relay
CLI use `node relay/legacy-catalogue-review.mjs --list`, or pass a source catalogue
ID and a JSON file with optional `name`, `itemIds` and `draftRevision`. To apply
that review, append `--apply-review <reviewId>`. These entry points use the
native PlentyONE catalogue REST API.

The legacy template can define market filters outside the saved catalogue.
When the old and new connectors are in separate backend sets, read those
filters in the old set with `legacy_catalogue_capture_filters` or
`node relay/legacy-catalogue-review.mjs --capture-filters <source-id>`. Pass the
result as `filterSnapshot` in the review input, or upload it in the PlentyONE UI
under **Vorlagenfilter aus anderem Plugin-Set übernehmen**. The snapshot is
specific to the source catalogue and its template. A market filter combines
with an optional item filter so the copy keeps the legacy market scope.

## Legacy product mapping preview

### Store a larger list of product mappings

A connection can attach a sealed list of up to 50,000 product mappings to a
draft. A row contains the PlentyONE `variationId` and the existing
Shopware `shopwareId`. Use `null` to exclude a variation from product export.
The import checks unique IDs in both directions. The active revision
continues to use its original list until the new draft is released.

Run `node relay/product-mappings.mjs <draft-revision> mappings.json` with
a JSON array of those rows and the normal PlentyONE relay credentials.
It stages the blocks, seals the complete list and saves a new unpublished
draft. Repeating the same command reuses already saved blocks and the same
draft. By default, the file is the entire new list, including an empty
array to remove every product mapping from the new draft. Use `--merge`
to keep the previous list and individual overrides and apply the file's
rows over them. Use `--export` in place of the file name to export an
effective list, including any individual overrides.

In the Terra setup, open **Verkaufskanäle und Zuordnungen → Produktzuordnungsliste**
to review or search the list. **Im Entwurf bearbeiten** adds an individual
override. To remove mappings, select up to 200 rows across pages, choose
**Entfernen prüfen** and save the preview as a new draft. In **Produkt**, the
removal clears selected overrides and both IDs of any selected main-variation
copy pair. In **Variantenkopie**, it clears only the explicit copy assignments
and keeps the parent mappings. The preview shows which assignments are affected.
Releasing that draft restores default mapping for those roles, which can create
new Shopware products or copies.
Choose **Variantenkopie zuordnen** to add an existing Shopware product as a
copy, or **Im Entwurf bearbeiten** in its row to change the target. Save the
draft with copy export enabled and an explicit parent assignment first.
The preview shows the parent, old copy and new copy. The product worker
checks the selected target against the expected Shopware parent and SKU.
For the other mapping grids, filter by either ID and select the visible rows
with the header checkbox. The resulting edits take effect when the draft is saved
and released.
Older revisions keep their original lists. Connection cleanup removes all
staged blocks and sealed lists that belong to that connection.

The REST API offers block upload, sealing, paging and lookup. MCP exposes
`product_mapping_store_block`, `product_mapping_seal_set`,
`product_mapping_read_page` and `product_mapping_lookup`. Pass `role=copy` to
the REST lookup or `role: "copy"` to the MCP tool to look up a sellable copy.
Choose **PlentyONE-SKU** in the grid, or send `sku` in REST or MCP, to search
the saved draft by its exact PlentyONE variation number. The lookup resolves
the effective assignment, including an individual override or exclusion.
Use the REST `product-copy-mapping` preview and apply routes, or the MCP tools
`product_copy_mapping_preview` and `product_copy_mapping_save`, to edit a copy.
Use the REST removal preview and confirmation routes or the MCP tools
`product_mapping_preview_removal` and `product_mapping_remove_from_draft`
to save the same change. Pass `role: "copy"` to both calls to keep the parent.
Catalogue export,
media, price/stock, cross-selling and order matching use the released
revision's effective mappings. The first product export after changing
the attached list starts a new full-export checkpoint.

`node relay/legacy-product-preflight.mjs <draft-revision> <selection.json>`
reads the legacy variation SKUs through the standard PlentyONE API and
verifies the matching Shopware products. Use the same credentials as for the
relay. The input contains `legacyMarketId`, `legacyAccountId` and an `items`
array with `itemId`, `variationId` and the expected `productNumber` from the
new catalogue for each selected product.

In **Alte Produktzuordnungen prüfen**, load candidates from a saved draft's
catalogue and download selected rows as the CLI selection JSON. The list uses
the catalogue article number and the native PlentyONE item's ID. Rows with
missing identifiers, ambiguous catalogue variants or invalid article numbers
are marked in the list. REST exposes this list at
`GET /setup/drafts/{revision}/legacy-product-candidates?page=1`, and MCP offers
`legacy_product_candidates` even without a configured Shopware connection.
To review a full page in the CLI or through MCP, submit `cataloguePage` in
place of `items`. The review reports excluded rows and the next page. On
apply, the automation reads the page again and compares the review ID before
saving any mappings.

The report proposes overrides for uniquely verified targets. It flags
conflicts with the draft, ambiguous SKUs, missing target products and product
number differences. Product and copy targets already assigned to an
incompatible role are reported before saving the review.

In Terra, open a saved draft and use **Alte Produktzuordnungen prüfen**.
Choose variants, the legacy market and account, and any additional checks.
**Auswahl in Shopware prüfen** queues a review for the configured
`relay/run-automation.mjs --apply` process. The table shows both eligible
and blocked results. Select confirmed rows and use **Auswahl in neuem
Entwurf speichern** to have the relay recompute the review and save a new
unpublished draft. Product assignments are appended to a sealed mapping list
by default. The completed job links to its new draft.

The same queue is available at `GET /connections/{connectionKey}/legacy-products`
and `POST /connections/{connectionKey}/legacy-products/{preview|apply}`
under the connector REST prefix. Use the job ID as `expectedJobId` when
submitting a command for the next operation and a fresh 32-character
hexadecimal `requestKey` for that command. Retry the same command with the
same key. MCP exposes `legacy_product_job_preview`, `legacy_product_job_status`
and `legacy_product_job_apply` without requiring Shopware credentials in the
MCP process. The configured relay supplies them.

Set `includeEncodedProductIds` to `true` to look for an old numeric Shopware
product ID when the selected PlentyONE market and account have no SKU record
for that variation. The Terra download can include this option. Recovery
requires an exact match to the native PlentyONE item, main variation and
product number, and exactly one Shopware product whose numeric ID contains
the variation ID. The Shopware product must have the same number and no
parent. A matching SKU recorded in a different market or account, an
inactive SKU in the selected scope, or an existing copy mapping blocks
recovery. Recovered proposals are marked `encoded_product_id` and use the
same reviewed draft workflow. For child variants and copies, use the
SKU-based review.

Set `includeMainCopies` to `true` to inspect legacy main-variation copy pairs
in the CLI or `legacy_products_preview` MCP tool. The report checks both
Shopware IDs against the PlentyONE market and account, the `_COPY` suffix and
the parent relation. It lists the source and target option IDs for review.
Choose verified pairs with `copyVariationIds` in the review. The relay seals
the reviewed parents in the standard product mapping set and their children
in `productCopyMappingSetId`, then saves both on an unpublished draft. Use
`includeVariantOptions` to review the corresponding attribute options in the
same pass. Source rows that claim other Shopware IDs require a new review.

Set `includeVariantOptions` to `true` to recover attribute value mappings
from verified variants. Include the main variations in the product selection
when reusing both parent and variant product IDs. The relay checks the main
variation's legacy SKU against the Shopware parent. It compares current
attribute and option names and checks that every observed option occurs on
the same verified variants as the PlentyONE value. Review the
`variantOptions.entries` for ambiguity, renamed values and conflicts with
existing mappings. The proposals use the regular `mappings.variantOption`
configuration.

Set `includeProductReferences` to `true` to review existing category,
manufacturer, delivery-time, unit, tag and property mappings. A proposal
requires matching names and the same assignments across the verified product
pairs. Property selections and free values also require matching property
group names. Free values use the language of the configured rule or German
for a new rule. They are saved as explicit value mappings. To enable the
creation of options for other values, select a group in the resulting draft.
Category names are read for the PlentyONE client configured in the draft.
Check `productReferences.products` for incomplete product evidence and
`productReferences.entries` for ambiguous matches and mapping conflicts.
Inherited Shopware references without a direct assignment are left for
separate review.

To save a reviewed subset, create `review.json` with the report's `reviewId`
and the selected `variationIds`, `attributeValueIds` or `referenceIds`.
Use the identifiers from `productReferences.proposedMappings`, such as
`category:947`, `propertyOption:258` or the displayed ID for a free value.
Run the same command with `--apply-review review.json` after the selection
file. The relay repeats the verification and stops if the
report has changed. A successful response gives the new draft revision. The
draft retains existing mappings and can be opened in PlentyONE for review.
Releasing it is a separate operation. Existing PlentyONE SKUs and Shopware
products are read only throughout this workflow.

Use `legacy_products_preview` and `legacy_products_save_review` for the
same workflow in MCP. Pass the CLI selection JSON as `selection`.
Set `saveAsMappingSet` to `true` in the review to merge the selected product
links into a sealed list rather than adding individual overrides to the draft.

## Review legacy sales-channel visibility

Use the same product selection with
`node relay/legacy-visibility.mjs <draft-revision> <selection.json>`. The
report compares direct Shopware visibility and current PlentyONE market
assignments for verified products. It flags restricted visibility, channels
outside the connection, and missing product overrides.

To let the connector manage selected existing full visibility links, first
release a revision with the confirmed product overrides, channel assignments,
and visibility export enabled, then pause that connection for the review.
Save the returned `reviewId` and selected `visibilityIds` in a JSON file.
Add `--adopt-review <review.json>` to the command. The action records
ownership of those exact Shopware visibility IDs. It leaves availability,
visibility levels and PlentyONE market assignments as they were. A later
product run can remove an adopted link if the corresponding market has gone
away and the Shopware row still has its original ID and full visibility.

MCP offers `legacy_visibility_preview` and `legacy_visibility_adopt_review`.
Adoption requires Shopware companion 0.1.27.
