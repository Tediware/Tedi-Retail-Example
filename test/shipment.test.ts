import assert from "node:assert/strict"
import { describe, it } from "node:test"

import { canonicalShipmentSchema, type CanonicalShipment } from "../lib/schemas"
import { generateSscc } from "../lib/sscc"

const PALLET = generateSscc(3)
const CARTON_A = generateSscc(1)
const CARTON_B = generateSscc(2)

/** The SCHEMAS.md example: one line, two cartons, one pallet. */
function shipment(): CanonicalShipment {
  return {
    poNumber: "PET-4471",
    shipmentNumber: "1783947600",
    shipDate: "2026-07-08",
    carrier: "UPS",
    shipTo: {
      name: "Petco DC 07",
      address1: "1 Distribution Way",
      city: "San Antonio",
      state: "TX",
      postalCode: "78218",
      country: "US",
    },
    lineItems: [
      {
        lineNumber: 1,
        sku: "SKU-100",
        description: "Cat tree, 48in",
        quantityShipped: 24,
        unitOfMeasure: "EA",
      },
    ],
    pallets: [{ sscc: PALLET }],
    cartons: [
      {
        sscc: CARTON_A,
        palletSscc: PALLET,
        contents: [{ lineNumber: 1, quantity: 12 }],
      },
      {
        sscc: CARTON_B,
        palletSscc: PALLET,
        contents: [{ lineNumber: 1, quantity: 12 }],
      },
    ],
  }
}

function issues(value: unknown): string[] {
  const result = canonicalShipmentSchema.safeParse(value)
  return result.success ? [] : result.error.issues.map((i) => i.message)
}

describe("SSCC labels", () => {
  it("generates the labels used in SCHEMAS.md", () => {
    assert.equal(CARTON_A, "009999990000000019")
    assert.equal(CARTON_B, "009999990000000026")
    assert.equal(PALLET, "009999990000000033")
  })
})

describe("shipment packing rules", () => {
  it("accepts palletized cartons whose contents add up", () => {
    assert.deepEqual(issues(shipment()), [])
  })

  it("accepts loose cartons with no pallets", () => {
    const s = shipment()
    delete s.pallets
    for (const carton of s.cartons) delete carton.palletSscc
    assert.deepEqual(issues(s), [])
  })

  it("rejects cartons that do not add up to the shipped quantity", () => {
    const s = shipment()
    s.cartons[1].contents[0].quantity = 11
    assert.deepEqual(issues(s), [
      "line 1: cartons contain 23, lineItems say 24",
    ])
  })

  it("rejects carton contents for a line that is not shipping", () => {
    const s = shipment()
    s.cartons[1].contents.push({ lineNumber: 2, quantity: 1 })
    assert.deepEqual(issues(s), [
      `carton ${CARTON_B} references line 2, which is not in lineItems`,
    ])
  })

  it("rejects a carton on a pallet that is not listed", () => {
    const s = shipment()
    const unknown = generateSscc(99)
    s.cartons[1].palletSscc = unknown
    assert.deepEqual(issues(s), [
      `carton ${CARTON_B} references pallet ${unknown}, which is not in pallets`,
    ])
  })

  it("rejects a pallet with no cartons", () => {
    const s = shipment()
    const empty = generateSscc(4)
    s.pallets!.push({ sscc: empty })
    assert.deepEqual(issues(s), [`pallet ${empty} has no cartons`])
  })

  it("rejects a label used twice", () => {
    const s = shipment()
    s.cartons[1].sscc = CARTON_A
    assert.deepEqual(issues(s), [
      "SSCC labels must be unique across all pallets and cartons",
    ])
  })
})
