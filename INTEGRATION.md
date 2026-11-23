# Retail Integration on Tediware

How a supplier's system exchanges purchase orders, ship notices, and invoices
with retailers through Tediware, using this app as the worked example. Covers
the document flow, the Tediware-side setup for one retailer, what changes when
you add a second, and the retail terms the canonical shapes rely on.

For the JSON this app sends and receives, see `SCHEMAS.md`. For the code, see
`AGENTS.md`.

## The document flow

```mermaid
sequenceDiagram
    autonumber
    participant R as Retailer
    participant T as Tediware
    participant A as Supplier app (this repo)

    R->>T: 850 purchase order (EDI over SFTP, AS2, or VAN)
    T-->>R: 997 acknowledgment
    Note over T: Translate EDI to JSON,<br/>inbound mapping to the canonical 850 implementation
    T->>A: POST /api/webhooks/tediware (resultId, traceGuid)
    A->>T: GET /platform/results/:id
    A->>T: GET /platform/artifacts/:id (the 850 JSON)
    Note over A: Translate to a canonical order,<br/>store it, show it in the inbox

    Note over A: User ships the order
    A->>T: POST /platform/partners/PETCO/ts/856 (canonical shipment)
    T-->>A: 200, queued (traceGuid)
    Note over T: Outbound mapping to the retailer's 856,<br/>render EDI
    T->>R: 856 advance ship notice
    T->>A: POST /api/webhooks/tediware/outbound (delivered)<br/>or /errors (failed)
    R-->>T: 997 acknowledgment

    Note over A: User invoices the order
    A->>T: POST /platform/partners/PETCO/ts/810 (canonical invoice)
    T-->>A: 200, queued (traceGuid)
    T->>R: 810 invoice
    T->>A: POST /api/webhooks/tediware/outbound or /errors
    R-->>T: 997 acknowledgment
```

Who does what:

| Concern                                      | Tediware | This app |
| -------------------------------------------- | -------- | -------- |
| Connection to the retailer (SFTP, AS2, VAN)  | yes      |          |
| Envelopes, control numbers, 997s             | yes      |          |
| Parsing and rendering EDI                    | yes      |          |
| Retailer-specific layout of the 856 and 810  | yes, in outbound mappings | |
| Retailer differences in the 850              | yes, in inbound mappings  | |
| Reading the canonical 850 JSON into an order |          | yes, `lib/tediware/inbound-order.ts` |
| Physical packing facts (cartons, pallets, SSCC labels) | | yes |
| Order state, numbering, what shipped and what is billed | | yes |

Two things about timing that trip people up:

- A 200 from the submit endpoint means the document is queued, not delivered.
  Delivery is confirmed later by the outbound webhook, and failure by the error
  webhook. The app shows each submission as pending, delivered, or failed.
- Webhooks only notify. The document itself is fetched with the result and
  artifact endpoints, so a webhook handler needs an API key as well as the
  webhook secret.

## Setting up Tediware for one retailer

The steps below set up Petco. Kroger follows the same steps with its own
specs and identifiers. Each step names the Tediware docs page that covers it in
full.

### 1. Before you start

- A Tediware account and a standard API key from
  https://tediware.com/app/api-keys.
- A public HTTPS URL for this app. Tediware does not deliver webhooks to
  `localhost`, so during development put a tunnel (for example `cloudflared` or
  `ngrok`) in front of `http://localhost:3007`.
- The retailer's EDI identifiers (ISA qualifier and ID) and connection details,
  from their onboarding packet.

### 2. Import the retailer's specs

Tediware calls a retailer's spec for one document type an implementation.
Under **Implementations**, the **Public** tab lists implementations Tediware has
already built; **Import** copies one into your organization. If one is not
listed, **Upload Guide** submits the retailer's PDF and Tediware returns the
implementation in 1 to 2 business days.
([Implementations](https://tediware.com/resources/docs/implementations))

| Retailer | Document                 | X12 release | Direction | Implementation |
| -------- | ------------------------ | ----------- | --------- | -------------- |
| Petco    | 850 Purchase Order       | 4010        | inbound   | TODO: link     |
| Petco    | 856 Advance Ship Notice  | 4010        | outbound  | TODO: link     |
| Petco    | 810 Invoice              | 4010        | outbound  | TODO: link     |
| Kroger   | 850 Purchase Order       | 5010        | inbound   | TODO: link     |
| Kroger   | 856 Advance Ship Notice  | 5010        | outbound  | TODO: link     |
| Kroger   | 810 Invoice              | 5010        | outbound  | TODO: link     |

### 3. Envelopes and connection

- **Internal envelope**: your own ISA identity. One for all retailers.
- **External envelope**: the retailer's ISA identity.
- **Connection**: the retailer's SFTP or AS2 details, or your VAN connection.
  For testing before the retailer is live, a sandbox connection lets you add
  EDI files by hand.

([Envelopes](https://tediware.com/resources/docs/envelopes),
[Connections](https://tediware.com/resources/docs/connections))

### 4. Webhooks

Create three standard webhooks, one per route. Use separate webhooks for
delivered and failed: both send the same body, so the route is the only thing
that tells them apart.
([Webhooks](https://tediware.com/resources/docs/webhooks))

| Webhook   | URL                                         | Secret goes in                     |
| --------- | ------------------------------------------- | ---------------------------------- |
| Inbound   | `https://<your-host>/api/webhooks/tediware`          | `TEDIWARE_WEBHOOK_SECRET`          |
| Delivered | `https://<your-host>/api/webhooks/tediware/outbound` | `TEDIWARE_OUTBOUND_WEBHOOK_SECRET` |
| Failed    | `https://<your-host>/api/webhooks/tediware/errors`   | `TEDIWARE_ERROR_WEBHOOK_SECRET`    |

### 5. The partner

Under **Partners**, add the retailer with key `PETCO`. The key is permanent and
appears in the submit URLs (`/platform/partners/PETCO/ts/856`). On the
**Configuration** card, set the two envelopes, the connection, and the three
webhooks. Turn on **Automatically send 997 acknowledgments** unless you already send
997s some other way; most retailers expect one for every 850.
([Partners](https://tediware.com/resources/docs/partners))

### 6. Inbound 850: the canonical implementation and mapping

This app reads one 850 shape no matter which retailer sent it. That shape is
an implementation you own, and each retailer gets an inbound mapping into it.

1. Duplicate the first retailer's imported 850 implementation and name the copy
   "Canonical Inbound 850". Starting from a real retailer's spec means every
   field in it is one you actually receive. One canonical implementation serves
   retailers on 4010 and 5010 alike.
2. Create an inbound mapping. For its source, load the retailer's sample 850
   with **From sample EDI** (most retailer guides include one), and pick the
   canonical implementation as its target. The AI assistant writes the
   transformation; check it in the **Validate** tab.
3. On the partner, add an inbound transaction setting for 850 and assign the
   mapping.

`fixtures/850/petco.json` and `fixtures/850/kroger.json` show what this app
expects to receive after that mapping. If a mapping fails, Tediware still
delivers and flags the result with `mappingFailed`; the app records the
document as failed on the Activity page instead of creating an order.
([Mappings: Inbound Mappings](https://tediware.com/resources/docs/mappings))

### 7. Outbound 856 and 810: sources and mappings

The app sends one shipment shape and one invoice shape to every retailer.
Each retailer's mapping turns them into that retailer's EDI.

1. Create a source for the 856 from the shipment example in `SCHEMAS.md`, and
   one for the 810 from the invoice example. Each source is shared by every
   retailer's mapping for that document. Note in the source's semantics what
   the mapping must do with the packing: join carton contents back to
   `lineItems` for item detail, and group cartons by `palletSscc` for the
   pallet level.
2. Create an outbound mapping per document on that source, targeting the
   retailer's imported 856 or 810 implementation.
3. On the partner, add outbound transaction settings for 856 and 810, each with
   its implementation and mapping.

([Mappings: Outbound Mappings](https://tediware.com/resources/docs/mappings),
[Outbound EDI API](https://tediware.com/resources/api-docs/outbound-edi))

### 8. Build and activate the flows

On the partner's **Flows** card, click **Build flow** for inbound and outbound,
then set each flow to **Active**. A submit to a partner with no active outbound
flow returns 404. Later configuration changes do not reach live traffic until
you click **Rebuild** on a flow that shows **Changes not live**.
([Flows](https://tediware.com/resources/docs/flows))

### 9. Configure and test the app

Set the variables in `.env.local` (see `.env.example` and the README), restart,
and check the startup summary shows every capability as live. Then:

1. Send the retailer's sample 850 to the inbound flow: POST it to the flow's
   **Endpoint**, or on a sandbox connection use **Add file** and **Process**.
   The order appears in the inbox.
2. Ship the order. The 856 submission shows as pending, then delivered or
   failed when the outbound or error webhook arrives.
3. Invoice the order and watch the 810 the same way.

Each partner's transaction settings default to production (ISA15 `P`). If the
retailer wants test traffic marked `T` during certification, change the usage
indicator on each transaction setting.

## Adding a second retailer

The design goal of this repo is that a second retailer needs Tediware
configuration only. For Kroger, that meant:

- Steps 2 through 8 again with Kroger's specs and identifiers, including a new
  partner with key `KROGER`.
- A new inbound mapping from Kroger's 850 into the same canonical 850
  implementation.
- New outbound mappings from the same 856 and 810 sources into Kroger's
  implementations.

What did not change: the canonical shapes, the webhook routes, the submit
code. The partner key travels on each inbound result, so orders are labeled
with the right retailer, and outbound submissions go to the partner stored on
the order.

The one place in this repo that can still grow is the qualifier preference
lists in `lib/tediware/inbound-order.ts`. Kroger sends no vendor item number
(only its own item code and a GTIN-14) and gives a delivery window instead of a
ship date, so the lists gained GTIN and UPC as fallback item keys. Expect these
lists to settle after a few retailers. Each addition should be a generic X12
code, never a retailer name, and both fixtures under `fixtures/850/` should
still pass `npm test`.

## Retail terms the shapes rely on

- **Vendor number**: the number the retailer assigned to you as a supplier.
  It arrives on the 850 (Petco: `REF*IA`; Kroger: the vendor party's ID) and
  retailers expect it back on the invoice.
- **Ship-to location ID**: the retailer's code for the store or DC. Retailers
  expect it echoed on the 856 and 810, so the app keeps it from the order.
- **SKU and buyer item number**: `sku` is always your own item number. The
  retailer's number for the same item is `buyerItemNumber`. When a retailer
  sends no vendor item number, the GTIN is the best item key a supplier can
  match on.
- **SSCC-18**: the serial number on each carton and pallet label (GS1-128
  barcode). The 856 lists every label so the DC can receive by scanning.
  `lib/sscc.ts` uses a placeholder GS1 company prefix (`0999999`); a real
  supplier uses their licensed prefix.
- **ASN hierarchy**: retailers want the 856 nested differently (Petco takes
  shipment, order, pack or tare, item; Kroger shipment, order, tare, pack,
  item). The app sends flat cartons with pallet references, the way a WMS
  exports them, and each retailer's outbound mapping builds its own hierarchy.
- **ASN timing**: retailers expect the 856 before the truck arrives. A late or
  missing ASN is a common source of chargebacks, which is why the app tracks
  delivery of each submission.

## Not covered by this app

Real retail programs usually ask for more than 850, 856, and 810. These are
left out on purpose to keep the example small:

- 855 PO acknowledgment (accepting, changing, or rejecting lines before
  shipping).
- 860 PO change from the retailer (Petco publishes one).
- 846 inventory advice (Petco publishes one).
- 812 credit/debit adjustment, which is how chargebacks often arrive (Petco
  publishes one).
- Allowances and charges on the 810. The invoice total equals the subtotal.
- Item pack details on the 856 (for example Petco's PO4). The shipment shape
  carries no pack size, so a mapping has to supply it.
- Partial shipments and backorders. An order ships once.
