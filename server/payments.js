import "./env.js"

const PAYSTACK_SECRET = process.env.PAYSTACK_SECRET_KEY

export function isPaystackEnabled() {
  return Boolean(PAYSTACK_SECRET)
}

export async function initializePaystack({ email, amountKobo, reference, metadata }) {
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
      callback_url: process.env.PAYSTACK_CALLBACK_URL || undefined,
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

  const res = await fetch(`https://api.paystack.co/transaction/verify/${reference}`, {
    headers: { Authorization: `Bearer ${PAYSTACK_SECRET}` },
  })

  const body = await res.json()
  if (!res.ok || !body.status) {
    throw new Error(body.message || "Payment verification failed.")
  }

  return body.data
}
