import "./env.js"
import { createHmac, timingSafeEqual } from "node:crypto"

const isValidPaystackSecret = (key) => /^sk_(live|test)_[a-zA-Z0-9]{20,}$/.test(key || "")
const PAYSTACK_SECRET = [
  process.env.PAYSTACK_SECRET_KEY,
  process.env.PAYSTACK_TEST_SECRET_KEY,
  process.env.PAYSTACK_LIVE_SECRET_KEY,
].find(isValidPaystackSecret)

export function isPaystackEnabled() {
  return isValidPaystackSecret(PAYSTACK_SECRET)
}

export function getPaystackMode() {
  if (!isPaystackEnabled()) return "not_configured"
  return PAYSTACK_SECRET.startsWith("sk_test_") ? "test" : "live"
}

export function isValidPaystackWebhook(rawBody, signature) {
  if (!PAYSTACK_SECRET || !signature || !Buffer.isBuffer(rawBody)) return false
  const expected = createHmac("sha512", PAYSTACK_SECRET).update(rawBody).digest("hex")
  const supplied = Buffer.from(signature, "hex")
  const digest = Buffer.from(expected, "hex")
  return supplied.length === digest.length && timingSafeEqual(supplied, digest)
}

export async function initializePaystack({ email, amountKobo, reference, metadata, callbackUrl }) {
  if (!PAYSTACK_SECRET) {
    throw new Error("Paystack is not configured.")
  }

  const res = await fetch("https://api.paystack.co/transaction/initialize", {
    method: "POST",
    headers: {
      Authorization: `Bearer ${PAYSTACK_SECRET}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({
      email,
      amount: amountKobo,
      reference,
      currency: process.env.PAYSTACK_CURRENCY || "NGN",
      metadata,
      callback_url: callbackUrl || process.env.PAYSTACK_CALLBACK_URL || undefined,
    }),
  })

  const body = await res.json()
  if (!res.ok || !body.status) {
    throw new Error(body.message || "Failed to initialize Paystack payment.")
  }

  return body.data
}

export async function verifyPaystack(reference) {
  if (!PAYSTACK_SECRET) {
    throw new Error("Paystack is not configured.")
  }

  const res = await fetch(`https://api.paystack.co/transaction/verify/${encodeURIComponent(reference)}`, {
    headers: { Authorization: `Bearer ${PAYSTACK_SECRET}` },
  })

  const body = await res.json()
  if (!res.ok || !body.status) {
    throw new Error(body.message || "Payment verification failed.")
  }

  return body.data
}
