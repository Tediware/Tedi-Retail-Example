import fs from "node:fs"
import path from "node:path"

import { signWebhookBody } from "../lib/tediware/signature"

/**
 * Dev-only harness: stages a result the way Tediware would, then signs and
 * POSTs a webhook notification to the running app, exercising the full inbound
 * path (verify, record, fetch, translate, create order) without a live
 * Tediware.
 *
 * The documents are the X12-shaped 850 JSON committed under `fixtures/850/`,
 * one per retailer, in the shape Tediware delivers once a partner's inbound
 * mapping targets the canonical 850 implementation. The same translator turns
 * each into a canonical order; no code here or in the app knows which
 * retailer it is.
 *
 * Usage (local, no Tediware configured):
 *   npm run webhook:send                  # Petco 850, result petco-1
 *   npm run webhook:send -- kroger        # Kroger 850, result kroger-1
 *   npm run webhook:send -- petco 2       # another Petco order (PO number gets -2)
 *
 * Usage (TEDIWARE_BASE_URL and TEDIWARE_API_KEY set):
 *   npm run webhook:send -- <result-id>   # replay a real result; the app fetches it live
 *
 * Re-running with the same arguments demonstrates replay idempotency (200
 * duplicate). Requires TEDIWARE_WEBHOOK_SECRET set in .env.local (any value);
 * the app must be running with the same secret.
 */

try {
  process.loadEnvFile(path.join(process.cwd(), ".env.local"))
} catch {
  // .env.local is optional; the secret may come from the ambient environment.
}

const secret = process.env.TEDIWARE_WEBHOOK_SECRET?.trim()
if (!secret) {
  console.error(
    "TEDIWARE_WEBHOOK_SECRET is not set. Add it to .env.local (any value), " +
      "restart the app so it uses the same secret, then run this again."
  )
  process.exit(1)
}

const appUrl =
  process.env.APP_URL?.replace(/\/+$/, "") ?? "http://localhost:3007"

// With a live Tediware configured the app fetches the result from the API, so
// only stage local fixtures when the app would actually read them.
const liveFetch =
  !!process.env.TEDIWARE_BASE_URL?.trim() &&
  !!process.env.TEDIWARE_API_KEY?.trim()

const fixturesDir = path.join(process.cwd(), "fixtures")
const traceGuid = crypto.randomUUID()

let resultId: string
if (liveFetch) {
  const id = process.argv[2]
  if (!id) {
    console.error(
      "Tediware is configured, so the app fetches results live. Pass a real " +
        "result id: npm run webhook:send -- <result-id>"
    )
    process.exit(1)
  }
  resultId = id
} else {
  const partner = (process.argv[2] ?? "petco").toLowerCase()
  const n = process.argv[3] ?? "1"
  if (!/^\d+$/.test(n)) {
    console.error(`Order number must be a positive integer, got "${n}".`)
    process.exit(1)
  }
  const source = path.join(fixturesDir, "850", `${partner}.json`)
  if (!fs.existsSync(source)) {
    const available = fs
      .readdirSync(path.join(fixturesDir, "850"))
      .map((f) => path.basename(f, ".json"))
    console.error(
      `No 850 fixture for "${partner}". Available: ${available.join(", ")}`
    )
    process.exit(1)
  }

  // Give each run its own PO number so repeated orders do not collide.
  const document = JSON.parse(fs.readFileSync(source, "utf8"))
  const beg = document.heading.beginning_segment_for_purchase_order_BEG
  if (n !== "1") beg.purchase_order_number_03 += `-${n}`

  resultId = `${partner}-${n}`
  const artifactId = `${resultId}-output`

  // Result metadata, shaped like GET /platform/results/:id. Tediware partner
  // keys are uppercase; the app lowercases them for its own records.
  const result = {
    id: resultId,
    traceGuid,
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
    nodeName: "Webhook",
    detail: {
      direction: "inbound",
      partner: { key: partner.toUpperCase() },
      artifacts: [
        { id: artifactId, usage: "output", contentType: "application/json" },
      ],
    },
  }

  for (const [dir, id, body] of [
    ["results", resultId, result],
    ["artifacts", artifactId, document],
  ] as const) {
    fs.mkdirSync(path.join(fixturesDir, dir), { recursive: true })
    fs.writeFileSync(
      path.join(fixturesDir, dir, `${id}.json`),
      JSON.stringify(body, null, 2)
    )
  }
}

const body = JSON.stringify({
  nodeId: 123,
  timestamp: new Date().toISOString(),
  output: { resultId, traceGuid },
  requestId: crypto.randomUUID(),
})

const response = await fetch(`${appUrl}/api/webhooks/tediware`, {
  method: "POST",
  headers: {
    "Content-Type": "application/json",
    "X-Webhook-Signature": signWebhookBody(body, secret),
    "X-Request-ID": crypto.randomUUID(),
  },
  body,
})

console.log(`POST /api/webhooks/tediware -> ${response.status}`)
console.log(await response.text())

if (!response.ok) process.exit(1)
