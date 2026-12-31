import express from "express"
import cors from "cors"
import path from "node:path"
import { readFileSync } from "node:fs"
import { fileURLToPath } from "node:url"
import { ENV_FILE_EXISTS } from "./env.js"
import { customAlphabet } from "nanoid"
import { getAll, insert, remove, findById, update } from "./db.js"
import { getPaystackMode, initializePaystack, verifyPaystack, isPaystackEnabled, isValidPaystackWebhook } from "./payments.js"
import {
  createEbookDownloadUrl,
  createOneTimeEbookDownloadToken,
  createSignedBookCoverUpload,
  createSignedEbookUpload,
  getAllowedAdminEmails,
  getSupabaseConfigStatus,
  hasSupabaseSettings,
  isSupabaseConfigured,
  removeBookCover,
  removeEbook,
  redeemOneTimeEbookDownloadToken,
  refreshAdminSession,
  signInAdmin,
  verifyEbookUpload,
  verifyBookCoverUpload,
  verifyAdminToken,
} from "./supabase.js"
import {
  sendEbookDelivery,
  sendPhysicalOrderConfirmation,
  sendDonationReceipt,
  notifyAdminNewDonation,
  notifyAdminNewOrder,
} from "./mail.js"

const nanoid = customAlphabet("abcdefghijklmnopqrstuvwxyz0123456789", 10)
const __dirname = path.dirname(fileURLToPath(import.meta.url))
const DIST_DIR = path.resolve(__dirname, "../dist")

const app = express()
app.use(cors())
app.post("/api/paystack/webhook", express.raw({ type: "application/json", limit: "1mb" }), async (req, res) => {
  const signature = req.get("x-paystack-signature")
  if (!isValidPaystackWebhook(req.body, signature)) {
    return res.status(401).json({ error: "Invalid Paystack signature." })
  }

  let event
  try {
    event = JSON.parse(req.body.toString("utf8"))
  } catch {
    return res.status(400).json({ error: "Invalid webhook payload." })
  }

  if (event.event !== "charge.success") return res.status(200).json({ received: true })

  const data = event.data || {}
  const reference = data.reference
  if (!reference) return res.status(400).json({ error: "Missing payment reference." })

  try {
    const payment = await verifyPaystack(reference)
    if (payment.status !== "success" || payment.reference !== reference) {
      return res.status(200).json({ received: true, reconciled: false })
    }

    const orders = await getAll("orders")
    const order = orders.find((item) => item.paymentRef === reference)
    if (order) {
      const expectedAmount = Math.round(order.price * 100)
      const expectedCurrency = process.env.PAYSTACK_CURRENCY || "NGN"
      if (payment.amount === expectedAmount && payment.currency === expectedCurrency) {
        await markOrderPaid(order.id, reference)
      }
      return res.status(200).json({ received: true, reconciled: true })
    }

    const donations = await getAll("donations")
    const donation = donations.find((item) => item.reference === reference)
    if (donation) {
      const expectedAmount = donation.amount * 100
      const expectedCurrency = donation.currency || process.env.PAYSTACK_CURRENCY || "NGN"
      if (payment.amount === expectedAmount && payment.currency === expectedCurrency) {
        await markDonationPaid(donation.id)
      }
      return res.status(200).json({ received: true, reconciled: true })
    }

    return res.status(200).json({ received: true, reconciled: false })
  } catch (error) {
    console.error("Paystack webhook reconciliation failed:", error)
    return res.status(502).json({ error: "Webhook received but reconciliation failed." })
  }
})
app.use(express.json())
app.get("/admin-ebooks", (_req, res) => res.redirect(302, "/admin"))
app.get(["/giving/checkout", "/giving/success"], (_req, res) => res.sendFile(path.join(__dirname, "giving.html")))
app.get("/setup-guide", (_req, res) => res.type("text/markdown").sendFile(path.join(__dirname, "PRODUCTION-SETUP.md")))
app.get("/download/ebook/:token", async (req, res) => {
  try {
    const objectPath = await redeemOneTimeEbookDownloadToken(req.params.token)
    if (!objectPath) return res.status(410).type("text/plain").send("This ebook link has expired or has already been used. Contact the bookstore for help.")
    const signedUrl = await createEbookDownloadUrl(objectPath, 120)
    res.redirect(302, signedUrl)
  } catch (error) {
    res.status(503).type("text/plain").send(`The ebook download is temporarily unavailable: ${error.message}`)
  }
})

const PORT = process.env.PORT || 4173
const configuredSiteOrigin = () => (process.env.PUBLIC_SITE_URL || `http://localhost:${PORT}`).replace(/\/$/, "")

function publicBook(book) {
  if (!book) return book
  const { ebookUrl, ebookPath, ebookFilename, coverPath, ...publicDetails } = book
  return { ...publicDetails, hasEbook: Boolean(ebookPath), hasCover: Boolean(book.coverUrl) }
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

app.post("/api/admin/verify-password", requireAuth, async (req, res) => {
  const password = typeof req.body?.password === "string" ? req.body.password : ""
  if (!password) return res.status(400).json({ error: "Password is required." })
  try {
    await signInAdmin(req.adminUser.email, password)
    res.json({ confirmed: true })
  } catch (error) {
    res.status(401).json({ error: "Password confirmation failed." })
  }
})

async function confirmAdminPassword(req, res) {
  const password = typeof req.body?.password === "string" ? req.body.password : ""
  if (!password) {
    res.status(400).json({ error: "Enter your admin password to confirm this deletion." })
    return false
  }
  try {
    await signInAdmin(req.adminUser.email, password)
    return true
  } catch {
    res.status(401).json({ error: "Password confirmation failed. Nothing was deleted." })
    return false
  }
}

async function markDonationPaid(donationId) {
  let donation = await findById("donations", donationId)
  if (!donation) return null
  if (donation.status !== "success") {
    donation = await update("donations", donationId, {
      status: "success",
      paidAt: new Date().toISOString(),
    })
  }

  if (!donation.receiptSentAt) {
    try {
      await sendDonationReceipt(donation)
      await notifyAdminNewDonation(donation)
      donation = await update("donations", donationId, {
        receiptSentAt: new Date().toISOString(),
      })
    } catch (error) {
      console.error("Donation confirmation email failed:", error)
    }
  }

  return donation
}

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
  if (donation.status === "success") {
    await markDonationPaid(donation.id)
    return res.json({ status: "success", donation: { amount: donation.amount, currency: donation.currency, category: donation.category } })
  }
  if (donation.status === "cancelled") return res.status(409).json({ error: "This contribution was cancelled and cannot be verified." })
  if (!isRealPaystackKey()) return res.status(503).json({ error: "Paystack is not configured." })
  try {
    const payment = await verifyPaystack(donation.reference)
    if (payment.status !== "success" || payment.reference !== donation.reference || payment.amount !== donation.amount * 100 || payment.currency !== donation.currency) {
      return res.status(402).json({ error: "Payment has not been confirmed." })
    }
    await markDonationPaid(donation.id)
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

const MAX_BOOK_COVER_BYTES = Number(process.env.BOOK_COVER_MAX_UPLOAD_BYTES || 10485760)
const ALLOWED_COVER_TYPES = new Set(["image/jpeg", "image/png", "image/webp"])

app.post("/api/bookstore/books/:id/cover/upload-session", requireAuth, async (req, res) => {
  if (!isSupabaseConfigured()) return res.status(503).json({ error: "Supabase storage is not configured." })
  const book = await findById("books", req.params.id)
  if (!book) return res.status(404).json({ error: "Book not found." })

  const filename = typeof req.body?.filename === "string" ? req.body.filename : "cover.jpg"
  const contentType = typeof req.body?.contentType === "string" ? req.body.contentType.toLowerCase() : ""
  const size = Number(req.body?.size)
  if (!ALLOWED_COVER_TYPES.has(contentType)) return res.status(400).json({ error: "Choose a JPG, PNG, or WebP cover image." })
  if (!Number.isSafeInteger(size) || size <= 0 || size > MAX_BOOK_COVER_BYTES) {
    return res.status(413).json({ error: `Cover image must be smaller than ${Math.floor(MAX_BOOK_COVER_BYTES / 1048576)} MB.` })
  }

  try {
    res.json(await createSignedBookCoverUpload(book.id, filename, contentType))
  } catch (error) {
    res.status(502).json({ error: error.message })
  }
})

app.post("/api/bookstore/books/:id/cover/complete", requireAuth, async (req, res) => {
  if (!isSupabaseConfigured()) return res.status(503).json({ error: "Supabase storage is not configured." })
  const book = await findById("books", req.params.id)
  if (!book) return res.status(404).json({ error: "Book not found." })
  const objectPath = typeof req.body?.path === "string" ? req.body.path : ""
  if (!objectPath.startsWith(`${book.id}/`) || objectPath.includes("..")) {
    return res.status(400).json({ error: "Invalid cover upload path." })
  }

  try {
    const metadata = await verifyBookCoverUpload(objectPath)
    const contentType = metadata?.metadata?.mimetype || metadata?.metadata?.contentType || metadata?.mimetype || metadata?.contentType
    const size = Number(metadata?.metadata?.size || metadata?.size || 0)
    if (contentType && !ALLOWED_COVER_TYPES.has(contentType)) {
      await removeBookCover(objectPath)
      return res.status(400).json({ error: "Uploaded file is not a supported cover image." })
    }
    if (size > MAX_BOOK_COVER_BYTES) {
      await removeBookCover(objectPath)
      return res.status(413).json({ error: "The cover image exceeds the configured file size limit." })
    }

    const publicUrl = `${process.env.SUPABASE_URL.replace(/\/$/, "")}/storage/v1/object/public/${encodeURIComponent(process.env.SUPABASE_COVER_BUCKET || "book-covers")}/${objectPath.split("/").map(encodeURIComponent).join("/")}`
    const previousPath = book.coverPath
    const filename = objectPath.split("/").at(-1)?.replace(/^\d+-[a-f0-9]+-/, "") || "cover.jpg"
    const updated = await update("books", book.id, { coverUrl: publicUrl, coverPath: objectPath, coverFilename: filename })
    if (previousPath && previousPath !== objectPath) {
      try { await removeBookCover(previousPath) } catch (error) { console.error("Could not remove previous cover object:", error.message) }
    }
    res.json(publicBook(updated))
  } catch (error) {
    res.status(502).json({ error: `Could not verify the cover image in Supabase: ${error.message}` })
  }
})

const MAX_EBOOK_UPLOAD_BYTES = Number(process.env.EBOOK_MAX_UPLOAD_BYTES || 524288000)

app.post("/api/bookstore/books/:id/ebook/upload-session", requireAuth, async (req, res) => {
  if (!isSupabaseConfigured()) return res.status(503).json({ error: "Supabase storage is not configured." })
  const book = await findById("books", req.params.id)
  if (!book) return res.status(404).json({ error: "Book not found." })
  if (book.format === "physical") return res.status(409).json({ error: "This listing is print-only and cannot have an ebook PDF." })

  const filename = typeof req.body?.filename === "string" ? req.body.filename : "ebook.pdf"
  const size = Number(req.body?.size)
  if (!filename.toLowerCase().endsWith(".pdf")) return res.status(400).json({ error: "Choose a PDF file." })
  if (!Number.isSafeInteger(size) || size <= 0 || size > MAX_EBOOK_UPLOAD_BYTES) {
    return res.status(413).json({ error: `PDF must be between 1 byte and ${Math.floor(MAX_EBOOK_UPLOAD_BYTES / 1048576)} MB.` })
  }

  try {
    res.json(await createSignedEbookUpload(book.id, filename))
  } catch (error) {
    res.status(502).json({ error: error.message })
  }
})

app.post("/api/bookstore/books/:id/ebook/complete", requireAuth, async (req, res) => {
  if (!isSupabaseConfigured()) return res.status(503).json({ error: "Supabase storage is not configured." })
  const book = await findById("books", req.params.id)
  if (!book) return res.status(404).json({ error: "Book not found." })
  if (book.format === "physical") return res.status(409).json({ error: "This listing is print-only." })

  const objectPath = typeof req.body?.path === "string" ? req.body.path : ""
  if (!objectPath.startsWith(`${book.id}/`) || objectPath.includes("..")) {
    return res.status(400).json({ error: "Invalid ebook upload path." })
  }

  try {
    const metadata = await verifyEbookUpload(objectPath)
    const contentType = metadata?.metadata?.mimetype || metadata?.metadata?.contentType || metadata?.mimetype || metadata?.contentType
    const size = Number(metadata?.metadata?.size || metadata?.size || 0)
    if (contentType && contentType !== "application/pdf") {
      await removeEbook(objectPath)
      return res.status(400).json({ error: "Uploaded file is not a PDF." })
    }
    if (size > MAX_EBOOK_UPLOAD_BYTES) {
      await removeEbook(objectPath)
      return res.status(413).json({ error: "The uploaded PDF exceeds the configured file size limit." })
    }

    const previousPath = book.ebookPath
    const filename = objectPath.split("/").at(-1)?.replace(/^\d+-[a-f0-9]+-/, "") || "ebook.pdf"
    const updated = await update("books", book.id, { ebookPath: objectPath, ebookFilename: filename, ebookUrl: "" })
    if (previousPath && previousPath !== objectPath) {
      try { await removeEbook(previousPath) } catch (error) { console.error("Could not remove previous ebook object:", error.message) }
    }
    res.json(publicBook(updated))
  } catch (error) {
    res.status(502).json({ error: `Could not verify the uploaded PDF in Supabase: ${error.message}` })
  }
})

app.delete("/api/bookstore/books/:id/cover", requireAuth, async (req, res) => {
  if (!(await confirmAdminPassword(req, res))) return
  const book = await findById("books", req.params.id)
  if (!book) return res.status(404).json({ error: "Book not found." })
  if (!book.coverPath && !book.coverUrl) return res.status(404).json({ error: "This book has no uploaded cover." })
  try {
    if (book.coverPath) await removeBookCover(book.coverPath)
    await update("books", book.id, { coverUrl: "", coverPath: "", coverFilename: "" })
    res.status(204).end()
  } catch (error) {
    res.status(502).json({ error: error.message })
  }
})

app.delete("/api/bookstore/books/:id/ebook", requireAuth, async (req, res) => {
  if (!(await confirmAdminPassword(req, res))) return
  const book = await findById("books", req.params.id)
  if (!book) return res.status(404).json({ error: "Book not found." })
  if (!book.ebookPath) return res.status(404).json({ error: "This book has no PDF to delete." })
  try {
    await removeEbook(book.ebookPath)
    await update("books", book.id, { ebookPath: "", ebookFilename: "", ebookUrl: "" })
    res.status(204).end()
  } catch (error) {
    res.status(502).json({ error: error.message })
  }
})

app.delete("/api/bookstore/books/:id", requireAuth, async (req, res) => {
  if (!(await confirmAdminPassword(req, res))) return
  const book = await findById("books", req.params.id)
  if (!book) return res.status(404).json({ error: "Book not found." })
  if (book.ebookPath) await removeEbook(book.ebookPath)
  if (book.coverPath) await removeBookCover(book.coverPath)
  await remove("books", req.params.id)
  res.status(204).end()
})

// ---------- Bookstore: orders ----------
async function fulfillOrder(orderId) {
  const order = await findById("orders", orderId)
  if (!order || order.status === "fulfilled") return order
  if (order.status !== "paid") {
    throw new Error("The order has not been confirmed as paid. The PDF was not sent.")
  }

  const book = await findById("books", order.bookId)
  if (!book) return order

  if (order.deliveryType === "email") {
    if (!book.ebookPath) throw new Error("This book does not have an ebook file uploaded.")
    const token = await createOneTimeEbookDownloadToken(order.id, book.ebookPath)
    const ebookUrl = `${configuredSiteOrigin()}/download/ebook/${token}`
    await sendEbookDelivery(order, { ...book, ebookUrl })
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
      .replace(
        "(0,N.jsxs)(`div`,{className:`flex items-center justify-between mb-5`,children:[(0,N.jsx)(`h2`,{className:`font-display text-lg`,children:`Books`}),(0,N.jsx)(mu,{onAdded:e=>c(t=>[e,...t])})]})",
        "(0,N.jsxs)(`div`,{className:`flex flex-wrap items-center justify-between gap-3 mb-5`,children:[(0,N.jsx)(`h2`,{className:`font-display text-lg`,children:`Books`}),(0,N.jsxs)(`div`,{className:`flex items-center gap-2`,children:[(0,N.jsx)(`a`,{href:`/admin-ebooks`,className:`inline-flex h-9 items-center rounded-md border border-gold/60 px-3 text-xs font-medium text-gold hover:bg-gold/10`,children:`Upload / manage PDFs`}),(0,N.jsx)(mu,{onAdded:e=>c(t=>[e,...t])})]})]})"
      )
      .replace("href:`/admin-ebooks`,className:", "href:`/admin-ebooks`,\"data-inline-ebook-upload\":`true`,className:")
      .replace(
        "(0,N.jsxs)(`div`,{className:`space-y-1.5`,children:[(0,N.jsx)(G,{htmlFor:`b-ebook`,children:`Ebook download URL`}),(0,N.jsx)(pl,{id:`b-ebook`,type:`url`,value:r.ebookUrl,onChange:l(`ebookUrl`),placeholder:`https://…/book.pdf`})]})",
        "(0,N.jsx)(`p`,{className:`rounded-md border border-gold/20 bg-gold/5 px-3 py-2 text-xs text-muted-foreground`,children:`After saving this listing, use Upload / manage PDFs in the Bookstore tab to attach the private PDF file. Do not paste a public download link.`})"
      )
      .replace("https://web.facebook.com/christ.goshen.7/", "https://web.facebook.com/christgoshencityassembly/")
      .replace("children:`Admin`", "children:`Login`")
      .replace("label:`Admin portal`", "label:`Login`")
      .replace("For now, please use the same bank and online giving details currently communicated on the main Christ Goshen platforms. This page can be wired to your preferred payment gateway (Flutterwave, Paystack, etc.) when credentials are ready.", "Account number: 3840033268 | Ecobank | Account name: Christ Goshen City Assembly")
    res.send(appBundle)
  } catch {
    next()
  }
})

app.use((req, res, next) => {
  const pathname = req.path.replace(/\/$/, "")
  const privatePath = pathname === "/admin" || pathname.startsWith("/admin/") || pathname.startsWith("/download/") || pathname === "/giving/success" || pathname === "/bookstore/success"
  if (privatePath) res.set("X-Robots-Tag", "noindex, nofollow, noarchive")
  next()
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
