import assert from "node:assert/strict"
import { describe, it } from "node:test"

import {
  computeSignature,
  signWebhookBody,
  verifyWebhookSignature,
} from "../lib/tediware/signature"

const config = { secret: "whsec_example", toleranceSeconds: 300 }
const body = '{"output":{"resultId":"petco-1"}}'
const t = 1767225600

describe("webhook signature", () => {
  it("matches a digest computed independently", () => {
    // printf '%s' '1767225600.{"output":{"resultId":"petco-1"}}' \
    //   | openssl dgst -sha256 -hmac whsec_example
    assert.equal(
      computeSignature(t, body, config.secret),
      "80a02137821653170b1d1a4f87dcd8fb237d9dcea312f066799ab308f3407ad1"
    )
  })

  it("accepts a delivery signed with the secret", () => {
    const header = signWebhookBody(body, config.secret, t)
    assert.deepEqual(verifyWebhookSignature(body, header, config, t + 10), {
      valid: true,
      timestamp: t,
    })
  })

  it("rejects a body changed after signing", () => {
    const header = signWebhookBody(body, config.secret, t)
    const result = verifyWebhookSignature(body + " ", header, config, t)
    assert.deepEqual(result, { valid: false, reason: "bad_signature" })
  })

  it("rejects a different secret", () => {
    const header = signWebhookBody(body, "whsec_other", t)
    const result = verifyWebhookSignature(body, header, config, t)
    assert.deepEqual(result, { valid: false, reason: "bad_signature" })
  })

  it("rejects a replay outside the tolerance window", () => {
    const header = signWebhookBody(body, config.secret, t)
    const result = verifyWebhookSignature(body, header, config, t + 301)
    assert.deepEqual(result, { valid: false, reason: "stale_timestamp" })
  })

  it("rejects a missing or malformed header", () => {
    for (const header of [null, "", "v1=abc", "t=notanumber,v1=abc"]) {
      assert.deepEqual(verifyWebhookSignature(body, header, config, t), {
        valid: false,
        reason: "malformed_header",
      })
    }
  })
})
