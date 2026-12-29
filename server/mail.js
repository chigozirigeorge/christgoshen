import "./env.js"

/**
 * Email helper — sends order confirmations and temporary ebook download links.
 * SMTP_* env vars are required for real order delivery.
 */

const SMTP_HOST = process.env.SMTP_HOST
const SMTP_PORT = Number(process.env.SMTP_PORT || 587)
const SMTP_USER = process.env.SMTP_USER
const SMTP_PASS = process.env.SMTP_PASS
const MAIL_FROM = process.env.MAIL_FROM || "Christ Goshen <noreply@christgoshen.org>"
const ADMIN_EMAIL = process.env.ADMIN_EMAIL || (process.env.ADMIN_EMAILS || "").split(",")[0].trim() || "admin@christgoshen.org"

let transporter = null

function escapeHtml(value = "") {
  return String(value).replace(/[&<>"']/g, (char) => ({
    "&": "&amp;",
    "<": "&lt;",
    ">": "&gt;",
    '"': "&quot;",
    "'": "&#39;",
  })[char])
}

async function getTransporter() {
  if (!SMTP_HOST || !SMTP_USER || !SMTP_PASS) throw new Error("Email delivery is not configured. Set SMTP_HOST, SMTP_USER, and SMTP_PASS.")
  if (transporter) return transporter
  const nodemailer = await import("nodemailer")
  transporter = nodemailer.default.createTransport({
    host: SMTP_HOST,
    port: SMTP_PORT,
    secure: SMTP_PORT === 465,
    auth: { user: SMTP_USER, pass: SMTP_PASS },
  })
  return transporter
}

async function sendMail({ to, subject, html, text }) {
  const transport = await getTransporter()
  const payload = { from: MAIL_FROM, to, subject, html, text }

  await transport.sendMail(payload)
  return { sent: true }
}

export async function sendEbookDelivery(order, book) {
  const subject = `Your ebook: ${book.title}`
  const customerName = escapeHtml(order.customerName)
  const title = escapeHtml(book.title)
  const downloadUrl = escapeHtml(book.ebookUrl)
  const text = [
    `Hello ${order.customerName},`,
    "",
    `Thank you for your purchase of "${book.title}" from Christ Goshen Bookstore.`,
    "",
    `Download your ebook here: ${book.ebookUrl}`,
    "",
    "If you have any issues, reply to this email or contact the church office.",
    "",
    "Blessings,",
    "Christ Goshen City Assembly",
  ].join("\n")

  const html = `
    <p>Hello ${customerName},</p>
    <p>Thank you for your purchase of <strong>${title}</strong> from Christ Goshen Bookstore.</p>
    <p><a href="${downloadUrl}">Click here to download your ebook</a></p>
    <p>If you have any issues, contact the church office.</p>
    <p>Blessings,<br/>Christ Goshen City Assembly</p>
  `

  return sendMail({ to: order.customerEmail, subject, html, text })
}

export async function sendPhysicalOrderConfirmation(order, book) {
  const subject = `Order confirmed: ${book.title}`
  const text = [
    `Hello ${order.customerName},`,
    "",
    `Your order for "${book.title}" has been received.`,
    `Delivery address: ${order.address}, ${order.city}, ${order.state}`,
    "",
    "Our team will process your order and contact you when it ships.",
    "",
    "Christ Goshen City Assembly",
  ].join("\n")

  const html = `
    <p>Hello ${escapeHtml(order.customerName)},</p>
    <p>Your order for <strong>${escapeHtml(book.title)}</strong> has been received.</p>
    <p><strong>Delivery address:</strong><br/>${escapeHtml(order.address)}<br/>${escapeHtml(order.city)}, ${escapeHtml(order.state)}</p>
    <p>Our team will process your order and contact you when it ships.</p>
    <p>Christ Goshen City Assembly</p>
  `

  return sendMail({ to: order.customerEmail, subject, html, text })
}

export async function sendDonationReceipt(donation) {
  const amount = `₦${Number(donation.amount).toLocaleString("en-NG")}`
  const category = escapeHtml(donation.category)
  const subject = `Giving receipt — ${amount}`
  const text = [
    `Hello ${donation.name || "Partner"},`,
    "",
    `Thank you for your ${donation.category} contribution of ${amount} to Christ Goshen City Assembly.`,
    `Payment reference: ${donation.reference}`,
    "",
    "May the Lord bless and multiply your seed.",
    "Christ Goshen City Assembly",
  ].join("\n")
  const html = `
    <p>Hello ${escapeHtml(donation.name || "Partner")},</p>
    <p>Thank you for your <strong>${category}</strong> contribution of <strong>${amount}</strong> to Christ Goshen City Assembly.</p>
    <p>Payment reference: <strong>${escapeHtml(donation.reference)}</strong></p>
    <p>May the Lord bless and multiply your seed.</p>
    <p>Christ Goshen City Assembly</p>
  `
  return sendMail({ to: donation.email, subject, html, text })
}

export async function notifyAdminNewDonation(donation) {
  const amount = `₦${Number(donation.amount).toLocaleString("en-NG")}`
  const text = [
    `New confirmed donation ${donation.id}`,
    `Name: ${donation.name || "Not provided"}`,
    `Email: ${donation.email}`,
    `Category: ${donation.category}`,
    `Amount: ${amount}`,
    `Reference: ${donation.reference}`,
  ].join("\n")
  return sendMail({
    to: ADMIN_EMAIL,
    subject: `New donation: ${amount}`,
    text,
    html: `<pre>${escapeHtml(text)}</pre>`,
  })
}

export async function notifyAdminNewOrder(order, book) {
  const subject = `New bookstore order: ${book.title}`
  const text = [
    `New order ${order.id}`,
    `Book: ${book.title}`,
    `Customer: ${order.customerName} <${order.customerEmail}>`,
    `Phone: ${order.customerPhone}`,
    `Delivery: ${order.deliveryType}`,
    order.deliveryType === "delivery" ? `Address: ${order.address}, ${order.city}, ${order.state}` : "",
    `Amount: ₦${order.price.toLocaleString()}`,
    `Status: ${order.status}`,
  ]
    .filter(Boolean)
    .join("\n")

  return sendMail({ to: ADMIN_EMAIL, subject, text, html: `<pre>${escapeHtml(text)}</pre>` })
}
