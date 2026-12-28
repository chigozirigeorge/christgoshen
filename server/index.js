import express from "express"
import cors from "cors"
import path from "node:path"
import { readFileSync } from "node:fs"
import { fileURLToPath } from "node:url"
import { ENV_FILE_EXISTS } from "./env.js"
import { customAlphabet } from "nanoid"
import { getAll, insert, remove, findById, update } from "./db.js"
import { getPaystackMode, initializePaystack, verifyPaystack, isPaystackEnabled } from "./payments.js"
import {
  createEbookDownloadUrl,
  getAllowedAdminEmails,
  getSupabaseConfigStatus,
  hasSupabaseSettings,
  isSupabaseConfigured,
  removeEbook,
  refreshAdminSession,
  signInAdmin,
  uploadEbook,
  verifyAdminToken,
} from "./supabase.js"
import {
  sendEbookDelivery,
  sendPhysicalOrderConfirmation,
  notifyAdminNewOrder,
} from "./mail.js"

const nanoid = customAlphabet("abcdefghijklmnopqrstuvwxyz0123456789", 10)
const __dirname = path.dirname(fileURLToPath(import.meta.url))
const DIST_DIR = path.resolve(__dirname, "../dist")

const app = express()
app.use(cors())
app.put("/api/bookstore/books/:id/ebook", express.raw({ type: "application/pdf", limit: "50mb" }))
app.use(express.json())
app.get("/admin-ebooks", (_req, res) => res.sendFile(path.join(__dirname, "admin-ebooks.html")))
app.get(["/giving/checkout", "/giving/success"], (_req, res) => res.sendFile(path.join(__dirname, "giving.html")))
app.get("/setup-guide", (_req, res) => res.type("text/markdown").sendFile(path.join(__dirname, "PRODUCTION-SETUP.md")))

const PORT = process.env.PORT || 4173

function publicBook(book) {
  if (!book) return book
  const { ebookUrl, ebookPath, ebookFilename, ...publicDetails } = book
  return { ...publicDetails, hasEbook: Boolean(ebookPath) }
}

async function requireAuth(req, res, next) {
  const header = req.headers.authorization || ""
  const token = header.replace("Bearer ", "")
  try {
    req.adminUser = await verifyAdminToken(token)
    if (!req.adminUser) return res.status(401).json({ error: "Not authenticated. Sign in with an authorized admin account." })
    next()
  } catch (error) {
    res.status(503).json({ error: error.message })
  }
}

app.post("/api/auth/login", async (req, res) => {
  const { email, password } = req.body || {}
  if (!email || !password) return res.status(400).json({ error: "Email and password are required." })
  if (!isSupabaseConfigured()) {
    const config = getSupabaseConfigStatus()
    const details = [
      !config.url && "correct SUPABASE_URL",
      !config.keyTypesRecognized && "the actual Supabase Publishable and Secret API keys (not example values)",
      config.keyTypesRecognized && !config.publishableKey && "a Publishable key in SUPABASE_ANON_KEY",
      config.keyTypesRecognized && !config.secretKey && "a Secret key in SUPABASE_SERVICE_ROLE_KEY",
    ].filter(Boolean)
    if (!getAllowedAdminEmails().length) details.push("the admin user's actual email in ADMIN_EMAILS")
    if (getSupabaseConfigStatus().keysWereReversed) details.push("swap the Publishable and Secret key values; the server currently compensates for them")
    return res.status(503).json({ error: `Admin sign-in is not connected yet. In server/.env, set ${details.join(", ")}; create that user under Supabase Authentication → Users.` })
  }
  try {
    const session = await signInAdmin(email, password)
    return res.json({
      token: session.access_token,
      refreshToken: session.refresh_token,
      user: { email: session.user.email, name: session.user.user_metadata?.full_name || session.user.email, role: "admin" },
    })
  } catch (error) {
    const status = /invalid login credentials|invalid email or password/i.test(error.message) ? 401 : 403
    res.status(status).json({ error: error.message })
  }
})

app.post("/api/auth/refresh", async (req, res) => {
  const { refreshToken } = req.body || {}
  if (!refreshToken) return res.status(400).json({ error: "Refresh token is required." })
  try {
    const session = await refreshAdminSession(refreshToken)
    res.json({ token: session.access_token, refreshToken: session.refresh_token, user: { email: session.user.email, role: "admin" } })
  } catch (error) {
    res.status(401).json({ error: error.message })
  }
})

app.get("/api/auth/me", requireAuth, (req, res) => {
  res.json({ user: { email: req.adminUser.email, name: req.adminUser.user_metadata?.full_name || req.adminUser.email, role: "admin" } })
})

const isRealPaystackKey = () => isPaystackEnabled()
const publicSiteUrl = (req) => (process.env.PUBLIC_SITE_URL || `${req.protocol}://${req.get("host")}`).replace(/\/$/, "")
const isRealMailConfig = () => Boolean(
  process.env.SMTP_HOST && !/\.{2,}|REPLACE_ME|YOUR_|example\.com/i.test(process.env.SMTP_HOST) &&
  process.env.SMTP_USER && !/\.{2,}|REPLACE_ME|YOUR_/i.test(process.env.SMTP_USER) &&
  process.env.SMTP_PASS && !/\.{2,}|REPLACE_ME|YOUR_/i.test(process.env.SMTP_PASS)
)

// ---------- Giving: start online contribution ----------
app.post("/api/giving/checkout", async (req, res) => {
  const { amount, email, name, category } = req.body || {}
  const amountNaira = Number(amount)
  if (!Number.isSafeInteger(amountNaira) || amountNaira < 100 || amountNaira > 100000000) {
    return res.status(400).json({ error: "Enter a valid contribution amount of at least ₦100." })
  }
  if (!email || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
    return res.status(400).json({ error: "Enter a valid email address for your payment receipt." })
  }
  if (name != null && typeof name !== "string") return res.status(400).json({ error: "Name must be text." })
  if (!isRealPaystackKey()) return res.status(503).json({ error: "Online giving is not enabled yet. Configure a real Paystack secret key." })
  if (!isSupabaseConfigured()) return res.status(503).json({ error: "Giving is unavailable until Supabase order storage is configured." })

  const donation = {
    id: nanoid(),
    name: String(name || "").trim().slice(0, 120),
    email: email.trim().toLowerCase(),
    category: ["tithe", "offering", "seed", "building", "other"].includes(category) ? category : "offering",
    amount: Math.round(amountNaira),
    currency: process.env.PAYSTACK_CURRENCY || "NGN",
    status: "pending",
    reference: `cg-give-${nanoid(12)}`,
    createdAt: new Date().toISOString(),
  }

  try {
    const payment = await initializePaystack({
      email: donation.email,
      amountKobo: donation.amount * 100,
      reference: donation.reference,
      metadata: { donationId: donation.id, category: donation.category, donorName: donation.name },
      callbackUrl: `${publicSiteUrl(req)}/giving/success`,
    })
    await insert("donations", donation)
    return res.status(201).json({ authorizationUrl: payment.authorization_url, reference: donation.reference })
  } catch (error) {
    return res.status(502).json({ error: error.message })
  }
})

app.get("/api/giving/verify/:reference", async (req, res) => {
  const donations = await getAll("donations")
  const donation = donations.find((item) => item.reference === req.params.reference)
  if (!donation) return res.status(404).json({ error: "Contribution not found." })
  if (donation.status === "success") return res.json({ status: "success", donation: { amount: donation.amount, currency: donation.currency, category: donation.category } })
  if (donation.status === "cancelled") return res.status(409).json({ error: "This contribution was cancelled and cannot be verified." })
  if (!isRealPaystackKey()) return res.status(503).json({ error: "Paystack is not configured." })
  try {
    const payment = await verifyPaystack(donation.reference)
    if (payment.status !== "success" || payment.reference !== donation.reference || payment.amount !== donation.amount * 100 || payment.currency !== donation.currency) {
      return res.status(402).json({ error: "Payment has not been confirmed." })
    }
    await update("donations", donation.id, { status: "success", paidAt: new Date().toISOString() })
    res.json({ status: "success", donation: { amount: donation.amount, currency: donation.currency, category: donation.category } })
  } catch (error) {
    res.status(502).json({ error: error.message })
  }
})

// ---------- Audio (sermons) ----------
app.get("/api/audio", async (_req, res) => {
  res.json(await getAll("audio"))
})

app.post("/api/audio", requireAuth, async (req, res) => {
  const { title, preacher, url, series, date } = req.body || {}
  if (!title || !url) {
    return res.status(400).json({ error: "title and url are required." })
  }
  const item = {
    id: nanoid(),
    title,
    preacher: preacher || "",
    url,
    series: series || "",
    date: date || new Date().toISOString().slice(0, 10),
    createdAt: new Date().toISOString(),
  }
  await insert("audio", item)
  res.status(201).json(item)
})

app.delete("/api/audio/:id", requireAuth, async (req, res) => {
  await remove("audio", req.params.id)
  res.status(204).end()
})

// ---------- Gallery ----------
app.get("/api/gallery", async (_req, res) => {
  res.json(await getAll("gallery"))
})

app.post("/api/gallery", requireAuth, async (req, res) => {
  const { title, url, caption } = req.body || {}
  if (!url) {
    return res.status(400).json({ error: "url is required." })
  }
  const item = {
    id: nanoid(),
    title: title || "",
    url,
    caption: caption || "",
    createdAt: new Date().toISOString(),
  }
  await insert("gallery", item)
  res.status(201).json(item)
})

app.delete("/api/gallery/:id", requireAuth, async (req, res) => {
  await remove("gallery", req.params.id)
  res.status(204).end()
})

// ---------- Bookstore: books ----------
app.get("/api/bookstore/books", async (_req, res) => {
  res.json((await getAll("books")).map(publicBook))
})

app.get("/api/bookstore/books/:id", async (req, res) => {
  const book = await findById("books", req.params.id)
  if (!book) return res.status(404).json({ error: "Book not found." })
  res.json(publicBook(book))
})

app.post("/api/bookstore/books", requireAuth, async (req, res) => {
  const { title, author, description, coverUrl, price, format } = req.body || {}
  if (!title || price == null || !Number.isFinite(Number(price)) || Number(price) <= 0) {
    return res.status(400).json({ error: "title and price are required." })
  }
  const bookFormat = format || "both"
  if (!["ebook", "physical", "both"].includes(bookFormat)) {
    return res.status(400).json({ error: "format must be ebook, physical, or both." })
  }
  if ((bookFormat === "ebook" || bookFormat === "both") && !isSupabaseConfigured()) {
    return res.status(503).json({ error: "Supabase must be configured before adding ebook listings." })
  }
  const item = {
    id: nanoid(),
    title,
    author: author || "",
    description: description || "",
    coverUrl: coverUrl || "",
    price: Number(price),
    format: bookFormat,
    ebookPath: "",
    createdAt: new Date().toISOString(),
  }
  await insert("books", item)
  res.status(201).json(publicBook(item))
})

app.put("/api/bookstore/books/:id/ebook", requireAuth, async (req, res) => {
  if (!isSupabaseConfigured()) return res.status(503).json({ error: "Supabase storage is not configured." })
  if (!req.is("application/pdf") || !Buffer.isBuffer(req.body) || req.body.length < 5 || req.body.subarray(0, 5).toString() !== "%PDF-") {
    return res.status(400).json({ error: "Upload a non-empty PDF file." })
  }
  const book = await findById("books", req.params.id)
  if (!book) return res.status(404).json({ error: "Book not found." })
  try {
    const stored = await uploadEbook(book.id, req.get("x-file-name") || `${book.id}.pdf`, req.body)
    const updated = await update("books", book.id, { ebookPath: stored.path, ebookFilename: stored.filename, ebookUrl: "" })
    res.json(publicBook(updated))
  } catch (error) {
    res.status(502).json({ error: error.message })
  }
})

app.delete("/api/bookstore/books/:id", requireAuth, async (req, res) => {
  const book = await findById("books", req.params.id)
  if (!book) return res.status(404).json({ error: "Book not found." })
  if (book.ebookPath) await removeEbook(book.ebookPath)
  await remove("books", req.params.id)
  res.status(204).end()
})

// ---------- Bookstore: orders ----------
async function fulfillOrder(orderId) {
  const order = await findById("orders", orderId)
  if (!order || order.status === "fulfilled") return order

  const book = await findById("books", order.bookId)
  if (!book) return order

  if (order.deliveryType === "email") {
    if (!book.ebookPath) throw new Error("This book does not have an ebook file uploaded.")
    await sendEbookDelivery(order, { ...book, ebookUrl: await createEbookDownloadUrl(book.ebookPath) })
  } else {
    await sendPhysicalOrderConfirmation(order, book)
  }

  await notifyAdminNewOrder(order, book)

  return update("orders", orderId, {
    status: "fulfilled",
    fulfilledAt: new Date().toISOString(),
  })
}

async function markOrderPaid(orderId, paymentRef) {
  const order = await update("orders", orderId, {
    status: "paid",
    paymentRef,
    paidAt: new Date().toISOString(),
  })
  if (!order) return null
  return fulfillOrder(orderId)
}

app.get("/api/bookstore/orders", requireAuth, async (_req, res) => {
  res.json(await getAll("orders"))
})

app.patch("/api/bookstore/orders/:id", requireAuth, async (req, res) => {
  const order = await findById("orders", req.params.id)
  if (!order) return res.status(404).json({ error: "Order not found." })

  const { status } = req.body || {}
  if (status !== "fulfilled") return res.status(400).json({ error: "Only fulfillment retries are supported." })
  if (order.status !== "paid") return res.status(409).json({ error: "Only verified paid orders can be fulfilled." })
  const updated = await fulfillOrder(order.id)
  res.json(updated)
})

app.post("/api/bookstore/orders", async (req, res) => {
  const {
    bookId,
    customerName,
    customerEmail,
    customerPhone,
    deliveryType,
    address,
    city,
    state,
  } = req.body || {}

  if (!bookId || typeof customerName !== "string" || !customerName.trim() || typeof customerEmail !== "string" || !deliveryType) {
    return res.status(400).json({
      error: "bookId, customerName, customerEmail, and deliveryType are required.",
    })
  }
  if (customerName.trim().length > 120 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(customerEmail.trim())) {
    return res.status(400).json({ error: "Enter a valid customer name and email address." })
  }

  if (!["email", "delivery"].includes(deliveryType)) {
    return res.status(400).json({ error: "deliveryType must be email or delivery." })
  }

  const book = await findById("books", bookId)
  if (!book) return res.status(404).json({ error: "Book not found." })

  if (!Number.isFinite(Number(book.price)) || Number(book.price) <= 0) return res.status(409).json({ error: "This book has an invalid price and cannot be purchased." })
  if (!isRealPaystackKey()) return res.status(503).json({ error: "Online payments are unavailable. Configure a real Paystack secret key before accepting orders." })
  if (!isSupabaseConfigured()) return res.status(503).json({ error: "Order storage is unavailable. Supabase must be configured before accepting orders." })
  if (!isRealMailConfig()) {
    return res.status(503).json({ error: "Email delivery is unavailable. Configure SMTP before accepting ebook orders." })
  }
  if (deliveryType === "email" && !book.ebookPath) return res.status(409).json({ error: "This ebook is not available yet. Please try again later." })

  if (deliveryType === "email" && book.format === "physical") {
    return res.status(400).json({ error: "This book is only available as a physical copy." })
  }
  if (deliveryType === "delivery" && book.format === "ebook") {
    return res.status(400).json({ error: "This book is only available as an ebook." })
  }
  if (deliveryType === "delivery" && (!address || !city || !state)) {
    return res.status(400).json({ error: "address, city, and state are required for delivery." })
  }

  const paymentRef = `cg-${nanoid(12)}`
  const order = {
    id: nanoid(),
    bookId: book.id,
    bookTitle: book.title,
    price: book.price,
    customerName: customerName.trim(),
    customerEmail: customerEmail.trim().toLowerCase(),
    customerPhone: typeof customerPhone === "string" ? customerPhone.trim().slice(0, 40) : "",
    deliveryType,
    address: address || "",
    city: city || "",
    state: state || "",
    status: "pending",
    paymentRef,
    createdAt: new Date().toISOString(),
    paidAt: null,
    fulfilledAt: null,
  }

  await insert("orders", order)

  try {
    const payment = await initializePaystack({
      email: customerEmail,
      amountKobo: Math.round(book.price * 100),
      reference: paymentRef,
      metadata: { orderId: order.id, bookId: book.id, deliveryType },
      callbackUrl: `${publicSiteUrl(req)}/bookstore/success`,
    })
    return res.status(201).json({
      order,
      payment: {
        provider: "paystack",
        authorizationUrl: payment.authorization_url,
        reference: payment.reference,
      },
    })
  } catch (err) {
    await update("orders", order.id, { status: "cancelled" })
    return res.status(502).json({ error: err.message })
  }
})

app.get("/api/bookstore/orders/verify/:reference", async (req, res) => {
  const orders = await getAll("orders")
  const order = orders.find((o) => o.paymentRef === req.params.reference)
  if (!order) return res.status(404).json({ error: "Order not found." })

  if (order.status === "fulfilled") {
    return res.json({ order, alreadyPaid: true })
  }

  if (order.status === "paid") {
    try {
      const fulfilled = await fulfillOrder(order.id)
      return res.json({ order: fulfilled, alreadyPaid: true })
    } catch (error) {
      return res.status(502).json({ error: `Payment is confirmed, but delivery needs retry: ${error.message}` })
    }
  }

  if (!isRealPaystackKey()) {
    return res.status(400).json({ error: "Paystack is not configured." })
  }

  try {
    const payment = await verifyPaystack(req.params.reference)
    if (payment.status !== "success" || payment.reference !== order.paymentRef || payment.amount !== Math.round(order.price * 100) || payment.currency !== (process.env.PAYSTACK_CURRENCY || "NGN")) {
      return res.status(402).json({ error: "Payment not completed.", payment })
    }
    const fulfilled = await markOrderPaid(order.id, req.params.reference)
    res.json({ order: fulfilled, payment })
  } catch (err) {
    res.status(502).json({ error: err.message })
  }
})

app.get("/api/health", (_req, res) => res.json({ ok: true }))

app.get("/api/readiness", (_req, res) => {
  const supabaseConfig = getSupabaseConfigStatus()
  const isPlaceholder = (value) => !value || /\.{2,}|REPLACE_ME|YOUR_|example\.com|yoursite\.com/i.test(value)
  const paystackConfigured = isRealPaystackKey()
  const emailConfigured = isRealMailConfig()
  const missing = []
  if (!supabaseConfig.url) missing.push("Set SUPABASE_URL to the project URL (https://<project-ref>.supabase.co) in server/.env.")
  if (!supabaseConfig.keyTypesRecognized) missing.push("Copy the actual Supabase Publishable and Secret API keys from Project Settings → API Keys. Replace sample, example, or unrelated key values.")
  else if (!supabaseConfig.publishableKey || !supabaseConfig.secretKey) missing.push("Use the Supabase Publishable key for SUPABASE_ANON_KEY and the Secret key for SUPABASE_SERVICE_ROLE_KEY. The server can detect and swap them if they are reversed.")
  if (supabaseConfig.keysWereReversed) missing.push("The Supabase publishable and secret keys were reversed in .env; the server has temporarily corrected them, but swap the two values in server/.env.")
  if (!getAllowedAdminEmails().length) missing.push("Set ADMIN_EMAILS to the email address of your Supabase Auth admin user.")
  if (!paystackConfigured) missing.push("Set a real PAYSTACK_TEST_SECRET_KEY or PAYSTACK_LIVE_SECRET_KEY (or PAYSTACK_SECRET_KEY) before accepting payments.")
  if (!emailConfigured) missing.push("Replace SMTP_HOST, SMTP_USER, and SMTP_PASS placeholders with a real SMTP account to deliver order emails.")
  if (!ENV_FILE_EXISTS) missing.push("Create server/.env by copying server/.env.example and replacing the placeholders.")
  const checks = {
    supabase: isSupabaseConfigured() && ![process.env.SUPABASE_SERVICE_ROLE_KEY, process.env.SUPABASE_ANON_KEY].some((value) => /REPLACE_ME|YOUR_/i.test(value || "")),
    database: hasSupabaseSettings() && isSupabaseConfigured(),
    payments: isPaystackEnabled() && paystackConfigured,
    email: emailConfigured,
    adminAllowlist: getAllowedAdminEmails().length > 0,
  }
  const ready = Object.values(checks).every(Boolean)
  res.status(ready ? 200 : 503).json({ ready, checks, supabaseConfig, paystackMode: getPaystackMode(), missing, localJsonMode: !hasSupabaseSettings() })
})

// Serve the website and API on one origin. The only frontend available here is
// a prebuilt bundle hardcoded to localhost:8787, so rewrite that API base to
// same-origin at response time instead of requiring unavailable frontend source.
app.get("/assets/:filename", (req, res, next) => {
  if (!req.params.filename.endsWith(".js")) return next()
  const assetPath = path.join(DIST_DIR, "assets", path.basename(req.params.filename))
  try {
    const source = readFileSync(assetPath, "utf8")
    res.set("Content-Type", "text/javascript; charset=utf-8")
    const appBundle = source
      .replace("var $n=`http://localhost:8787`", "var $n=``")
      .replace("_.useState(`admin@christgoshen.org`),[o,s]=_.useState(`demo1234`)", "_.useState(``),[o,s]=_.useState(``)")
      .replace("Sign in to manage sermons and gallery", "Sign in to manage site content and bookstore")
      .replace("Demo mode.", "Secure sign-in.")
      .replace("Credentials are pre-filled below. Real authentication can be wired when ready.", "Use the email and password configured for your Supabase admin account.")
    res.send(appBundle)
  } catch {
    next()
  }
})

app.use(express.static(DIST_DIR))
app.use((req, res) => {
  if (req.method !== "GET") return res.status(404).json({ error: "Not found." })
  if (req.path.startsWith("/api/")) return res.status(404).json({ error: "API endpoint not found." })
  res.sendFile(path.join(DIST_DIR, "index.html"))
})

app.listen(PORT, () => {
  console.log(`Christ Goshen API listening on http://localhost:${PORT}`)
})
