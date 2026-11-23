import assert from "node:assert/strict"
import fs from "node:fs"
import path from "node:path"
import { describe, it } from "node:test"

import { canonicalOrderSchema } from "../lib/schemas"
import {
  resolveOrderPayload,
  translateInbound850,
} from "../lib/tediware/inbound-order"

/**
 * The second-retailer acceptance test in executable form: two retailers'
 * 850s, built from their own implementation guides, go through the same
 * translator with no retailer-specific code and come out as valid canonical
 * orders.
 */

function load850(partner: string): Record<string, unknown> {
  const file = path.join(process.cwd(), "fixtures", "850", `${partner}.json`)
  return JSON.parse(fs.readFileSync(file, "utf8"))
}

/** Parse, then drop undefined keys so comparisons read like the JSON on the wire. */
function canonical(document: unknown, partnerKey: string): unknown {
  const order = canonicalOrderSchema.parse(
    resolveOrderPayload(document, partnerKey)
  )
  return JSON.parse(JSON.stringify(order))
}

describe("translating an inbound 850", () => {
  it("Petco: vendor item number as sku, Petco SKU as buyer item number", () => {
    assert.deepEqual(canonical(load850("petco"), "PETCO"), {
      poNumber: "PET-900001",
      partner: "petco",
      orderDate: "2026-07-06",
      // REF*IA (internal vendor number)
      vendorNumber: "2781",
      // DTM*118 (requested pick-up); DTM*106 (required by) is lower priority
      requestedShipDate: "2026-07-16",
      currency: "USD",
      shipTo: {
        name: "Petco Distribution Center 21",
        address1: "3300 Fulfillment Rd",
        city: "Columbus",
        state: "OH",
        postalCode: "43219",
        country: "US",
        locationId: "1221",
      },
      lineItems: [
        {
          lineNumber: 1,
          sku: "LB-3300",
          buyerItemNumber: "2153388",
          description: "Litter box, hooded, jumbo",
          quantityOrdered: 40,
          unitOfMeasure: "EA",
          unitPrice: 19.5,
        },
        {
          lineNumber: 2,
          sku: "TL-0090",
          buyerItemNumber: "2153390",
          description: "Cat litter, clumping, 40 lb",
          quantityOrdered: 100,
          unitOfMeasure: "EA",
          unitPrice: 14.25,
        },
      ],
    })
  })

  it("Kroger: GTIN as sku, no line numbers, no currency, no ship date", () => {
    assert.deepEqual(canonical(load850("kroger"), "KROGER"), {
      poNumber: "100000910001",
      partner: "kroger",
      orderDate: "2026-07-06",
      // No REF*IA; falls back to the vendor (VN) party's id
      vendorNumber: "1624490",
      // Only delivery-window DTMs (063/064), which are not a ship date
      requestedShipDate: null,
      // No CUR segment
      currency: "USD",
      // The ST party, not the BT (bill-to) party that also has N3/N4
      shipTo: {
        name: "Example Fresh Center",
        address1: "8900 Distribution Pkwy",
        city: "Las Vegas",
        state: "NV",
        postalCode: "891651838",
        country: "US",
        locationId: "0812345670001",
      },
      lineItems: [
        {
          // PO1-01 absent; numbered by position
          lineNumber: 1,
          // No vendor item number; GTIN-14 (UK) is the next best key
          sku: "10099999000013",
          buyerItemNumber: "100559554",
          description: "DOG TREATS BEEF 6 OZ",
          quantityOrdered: 120,
          unitOfMeasure: "CA",
          unitPrice: 27.92,
        },
        {
          lineNumber: 2,
          sku: "10099999000020",
          buyerItemNumber: "401063014",
          description: "CAT TREATS SALMON 3 OZ",
          quantityOrdered: 156,
          unitOfMeasure: "CA",
          unitPrice: 26.32,
        },
      ],
    })
  })

  it("labels the order with the configured partner when the result has no partner key", () => {
    const previous = process.env.TEDIWARE_PARTNER_KEY
    process.env.TEDIWARE_PARTNER_KEY = "PETCO"
    try {
      const order = resolveOrderPayload(load850("petco")) as {
        partner: string
      }
      assert.equal(order.partner, "petco")
    } finally {
      if (previous === undefined) delete process.env.TEDIWARE_PARTNER_KEY
      else process.env.TEDIWARE_PARTNER_KEY = previous
    }
  })

  it("rejects a document that is not X12-shaped 850 JSON", () => {
    assert.throws(
      () => resolveOrderPayload({ poNumber: "PET-1" }, "PETCO"),
      /not X12-shaped 850 JSON/
    )
  })

  it("names the missing ship-to party", () => {
    const document = load850("petco")
    const heading = document.heading as Record<string, unknown>
    delete heading.name_N1_loop
    assert.throws(
      () => translateInbound850(document, "petco"),
      /no ship-to party/
    )
  })
})
