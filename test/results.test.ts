import assert from "node:assert/strict"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { after, before, describe, it } from "node:test"

import { canonicalOrderSchema } from "../lib/schemas"
import { resolveOrderPayload } from "../lib/tediware/inbound-order"
import type { ResultResponse } from "../lib/tediware/results"

/**
 * The inbound fetch path with no Tediware configured: result metadata and the
 * output artifact are read from fixtures in a temporary working directory,
 * taking the same two steps as a live fetch.
 */

const repo = process.cwd()
const work = fs.mkdtempSync(path.join(os.tmpdir(), "tedi-consumer-test-"))
let results: typeof import("../lib/tediware/results")

function stage(id: string, partner: string, detail: object = {}) {
  const artifactId = `${id}-output`
  const result = {
    id,
    traceGuid: "00000000-0000-0000-0000-000000000000",
    createdAt: "2026-07-06T00:00:00Z",
    updatedAt: "2026-07-06T00:00:00Z",
    nodeName: "Webhook",
    detail: {
      direction: "inbound",
      partner: { key: partner.toUpperCase() },
      artifacts: [
        // The input artifact is the raw EDI; only the JSON output is fetched.
        {
          id: `${id}-input`,
          usage: "input",
          contentType: "application/edi-x12",
        },
        { id: artifactId, usage: "output", contentType: "application/json" },
      ],
      ...detail,
    },
  }
  fs.writeFileSync(
    path.join(work, "fixtures", "results", `${id}.json`),
    JSON.stringify(result)
  )
  fs.copyFileSync(
    path.join(repo, "fixtures", "850", `${partner}.json`),
    path.join(work, "fixtures", "artifacts", `${artifactId}.json`)
  )
}

before(async () => {
  delete process.env.TEDIWARE_BASE_URL
  delete process.env.TEDIWARE_API_KEY
  fs.mkdirSync(path.join(work, "fixtures", "results"), { recursive: true })
  fs.mkdirSync(path.join(work, "fixtures", "artifacts"), { recursive: true })
  for (const partner of ["petco", "kroger"]) stage(`${partner}-1`, partner)
  stage("petco-failed", "petco", {
    mappingFailed: true,
    mappingError: {
      kind: "validation",
      message: "Mapped output does not match the canonical implementation",
      errors: ["/heading must have required property 'BEG'"],
    },
  })
  // The fixtures directory is resolved from the working directory at import.
  process.chdir(work)
  results = await import("../lib/tediware/results")
})

after(() => {
  process.chdir(repo)
  fs.rmSync(work, { recursive: true, force: true })
})

describe("fetching an inbound document", () => {
  for (const partner of ["petco", "kroger"]) {
    it(`${partner}: result -> output artifact -> canonical order`, async () => {
      const { result, document } = await results.fetchInboundDocument(
        `${partner}-1`
      )
      assert.equal(results.mappingFailure(result), null)
      const order = canonicalOrderSchema.parse(
        resolveOrderPayload(document, result.detail.partner?.key)
      )
      assert.equal(order.partner, partner)
      assert.equal(order.lineItems.length, 2)
    })
  }

  it("reports a flagged mapping failure before anything parses the document", async () => {
    const { result } = await results.fetchInboundDocument("petco-failed")
    assert.equal(
      results.mappingFailure(result),
      "Inbound mapping failed (validation); " +
        "Mapped output does not match the canonical implementation; " +
        "/heading must have required property 'BEG'"
    )
  })

  it("reads a mapping error from an older result as a plain string", () => {
    const result = {
      detail: { mappingFailed: true, mappingError: "expression failed" },
    } as ResultResponse
    assert.equal(
      results.mappingFailure(result),
      "Inbound mapping failed; expression failed"
    )
  })

  it("refuses ids that could escape the fixtures directory", async () => {
    await assert.rejects(
      results.fetchInboundDocument("../secrets"),
      /unexpected characters/
    )
  })
})
