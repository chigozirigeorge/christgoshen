import "./env.js"
import { createHash, randomBytes } from "node:crypto"

const SUPABASE_URL = process.env.SUPABASE_URL?.trim().replace(/\/$/, "")
const configuredAnonKey = process.env.SUPABASE_ANON_KEY?.trim()
const configuredServiceKey = process.env.SUPABASE_SERVICE_ROLE_KEY?.trim()
// Recover safely if the dashboard keys were pasted into the opposite env names.
const keysWereReversed = configuredAnonKey?.startsWith("sb_secret_") && configuredServiceKey?.startsWith("sb_publishable_")
const SUPABASE_ANON_KEY = keysWereReversed ? configuredServiceKey : configuredAnonKey
const SUPABASE_SERVICE_ROLE_KEY = keysWereReversed ? configuredAnonKey : configuredServiceKey
const EBOOK_BUCKET = process.env.SUPABASE_EBOOK_BUCKET || "ebooks"
const COVER_BUCKET = process.env.SUPABASE_COVER_BUCKET || "book-covers"

export function getAllowedAdminEmails() {
  return (process.env.ADMIN_EMAILS || process.env.ADMIN_EMAIL || "")
    .split(",")
    .map((item) => item.trim().toLowerCase())
    .filter(Boolean)
}

export function isSupabaseConfigured() {
  return Boolean(
    SUPABASE_URL &&
      /^https:\/\/[a-z0-9-]+\.supabase\.co$/i.test(SUPABASE_URL) &&
      SUPABASE_ANON_KEY?.startsWith("sb_publishable_") &&
      SUPABASE_SERVICE_ROLE_KEY?.startsWith("sb_secret_") &&
      ![SUPABASE_ANON_KEY, SUPABASE_SERVICE_ROLE_KEY].some((value) => /REPLACE_ME|YOUR_/i.test(value))
  )
}

export function hasSupabaseSettings() {
  return Boolean(process.env.SUPABASE_URL || process.env.SUPABASE_ANON_KEY || process.env.SUPABASE_SERVICE_ROLE_KEY)
}

export function getSupabaseConfigStatus() {
  const projectUrlValid = Boolean(SUPABASE_URL && /^https:\/\/[a-z0-9-]+\.supabase\.co$/i.test(SUPABASE_URL))
  const isSupportedKey = (key) => key?.startsWith("sb_publishable_") || key?.startsWith("sb_secret_")
  return {
    url: projectUrlValid,
    publishableKey: Boolean(SUPABASE_ANON_KEY?.startsWith("sb_publishable_") && !/REPLACE_ME|YOUR_/i.test(SUPABASE_ANON_KEY)),
    secretKey: Boolean(SUPABASE_SERVICE_ROLE_KEY?.startsWith("sb_secret_") && !/REPLACE_ME|YOUR_/i.test(SUPABASE_SERVICE_ROLE_KEY)),
    keysWereReversed: projectUrlValid && keysWereReversed,
    keyTypesRecognized: Boolean(isSupportedKey(configuredAnonKey) && isSupportedKey(configuredServiceKey)),
  }
}

export function requireSupabaseConfig() {
  if (!isSupabaseConfigured()) {
    throw new Error("Supabase is not configured. Set SUPABASE_URL, SUPABASE_ANON_KEY, and SUPABASE_SERVICE_ROLE_KEY.")
  }
}

async function request(path, { method = "GET", body, headers = {}, service = true } = {}) {
  requireSupabaseConfig()
  const key = service ? SUPABASE_SERVICE_ROLE_KEY : SUPABASE_ANON_KEY
  const response = await fetch(`${SUPABASE_URL}${path}`, {
    method,
    headers: {
      apikey: key,
      ...(service ? { Authorization: `Bearer ${SUPABASE_SERVICE_ROLE_KEY}` } : {}),
      ...(service && path.startsWith("/rest/v1/") ? { "Accept-Profile": "public", "Content-Profile": "public" } : {}),
      ...(typeof Blob !== "undefined" && body instanceof Blob ? { "Content-Type": body.type || "application/octet-stream" } : {}),
      ...(body && !(body instanceof ArrayBuffer) && !(body instanceof Uint8Array) && !(typeof Buffer !== "undefined" && Buffer.isBuffer(body)) && !(typeof Blob !== "undefined" && body instanceof Blob)
        ? { "Content-Type": "application/json" }
        : {}),
      ...headers,
    },
    body: body == null ? undefined : typeof body === "string" || body instanceof ArrayBuffer || body instanceof Uint8Array || (typeof Buffer !== "undefined" && Buffer.isBuffer(body)) || (typeof Blob !== "undefined" && body instanceof Blob) ? body : JSON.stringify(body),
  })
  const text = await response.text()
  let result
  try {
    result = text ? JSON.parse(text) : null
  } catch {
    result = text
  }
  if (!response.ok) {
    throw new Error(result?.message || result?.msg || result?.error_description || `Supabase request failed (${response.status}).`)
  }
  return result
}

export async function signInAdmin(email, password) {
  const result = await request("/auth/v1/token?grant_type=password", {
    method: "POST",
    service: false,
    body: { email, password },
  })
  const allowed = getAllowedAdminEmails()
  if (!allowed.length) throw new Error("Admin access is not configured. Add at least one address to ADMIN_EMAILS.")
  if (!allowed.includes(result.user?.email?.toLowerCase())) {
    throw new Error("This account is not authorized for the admin portal.")
  }
  if (!result.user?.email_confirmed_at && !result.user?.confirmed_at) {
    throw new Error("Confirm this user's email in Supabase Authentication → Users, then try signing in again.")
  }
  return result
}

export async function refreshAdminSession(refreshToken) {
  const session = await request("/auth/v1/token?grant_type=refresh_token", {
    method: "POST",
    service: false,
    body: { refresh_token: refreshToken },
  })
  const allowed = getAllowedAdminEmails()
  if (!allowed.length) throw new Error("Admin access is not configured. Add at least one address to ADMIN_EMAILS.")
  if (!allowed.includes(session.user?.email?.toLowerCase())) {
    throw new Error("This account is not authorized for the admin portal.")
  }
  return session
}

export async function verifyAdminToken(token) {
  if (!token) return null
  requireSupabaseConfig()
  const response = await fetch(`${SUPABASE_URL}/auth/v1/user`, {
    headers: { apikey: SUPABASE_ANON_KEY, Authorization: `Bearer ${token}` },
  })
  if (!response.ok) return null
  const user = await response.json()
  const allowed = getAllowedAdminEmails()
  if (!allowed.length) return null
  return allowed.includes(user.email?.toLowerCase()) ? user : null
}

export async function uploadEbook(bookId, filename, bytes) {
  const safeName = filename.replace(/[^a-zA-Z0-9._-]/g, "_").slice(-120) || "ebook.pdf"
  const objectPath = `${bookId}/${Date.now()}-${safeName}`
  await request(`/storage/v1/object/${encodeURIComponent(EBOOK_BUCKET)}/${objectPath.split("/").map(encodeURIComponent).join("/")}`, {
    method: "POST",
    body: bytes,
    headers: { "Content-Type": "application/pdf", "x-upsert": "false" },
  })
  return { path: objectPath, filename: safeName }
}

export async function removeEbook(objectPath) {
  if (!objectPath) return
  await request(`/storage/v1/object/${encodeURIComponent(EBOOK_BUCKET)}`, {
    method: "DELETE",
    body: { prefixes: [objectPath] },
  })
}

export async function createEbookDownloadUrl(objectPath, expiresIn = Number(process.env.EBOOK_SIGNED_URL_TTL_SECONDS || 120)) {
  if (!objectPath) throw new Error("No ebook has been uploaded for this book.")
  const result = await request(`/storage/v1/object/sign/${encodeURIComponent(EBOOK_BUCKET)}/${objectPath.split("/").map(encodeURIComponent).join("/")}`, {
    method: "POST",
    body: { expiresIn },
  })
  const signedPath = result?.signedURL || result?.signedUrl
  if (!signedPath) throw new Error("Supabase did not return an ebook download link.")
  const signedUrl = new URL(signedPath.startsWith("http") ? signedPath : `${SUPABASE_URL}/storage/v1${signedPath}`)
  signedUrl.searchParams.set("download", objectPath.split("/").pop() || "ebook.pdf")
  return signedUrl.toString()
}

export async function createOneTimeEbookDownloadToken(orderId, objectPath) {
  if (!orderId || !objectPath) throw new Error("An order and uploaded ebook are required to create a download link.")
  const token = randomBytes(32).toString("base64url")
  const tokenHash = createHash("sha256").update(token).digest("hex")
  const expiresAt = new Date(Date.now() + Number(process.env.EBOOK_LINK_TTL_SECONDS || 604800) * 1000).toISOString()

  await request(`/rest/v1/ebook_download_tokens?order_id=eq.${encodeURIComponent(orderId)}&redeemed_at=is.null`, {
    method: "PATCH",
    body: { redeemed_at: new Date().toISOString() },
    headers: { Prefer: "return=minimal" },
  })
  await request("/rest/v1/ebook_download_tokens", {
    method: "POST",
    body: { token_hash: tokenHash, order_id: orderId, storage_path: objectPath, expires_at: expiresAt },
    headers: { Prefer: "return=minimal" },
  })
  return token
}

export async function redeemOneTimeEbookDownloadToken(token) {
  if (!/^[A-Za-z0-9_-]{40,60}$/.test(token || "")) return null
  const tokenHash = createHash("sha256").update(token).digest("hex")
  const result = await request("/rest/v1/rpc/redeem_ebook_download", {
    method: "POST",
    body: { p_token_hash: tokenHash },
  })
  return typeof result === "string" && result ? result : null
}

export async function listRecords(collection) {
  return request(`/rest/v1/${encodeURIComponent(collection)}?select=id,data&order=created_at.desc`).then((rows) => rows.map((row) => ({ id: row.id, ...row.data })))
}

export async function insertRecord(collection, item) {
  await request(`/rest/v1/${encodeURIComponent(collection)}`, {
    method: "POST",
    body: { id: item.id, data: item, created_at: item.createdAt || new Date().toISOString() },
    headers: { Prefer: "return=minimal" },
  })
  return item
}

export async function getRecord(collection, id) {
  const rows = await request(`/rest/v1/${encodeURIComponent(collection)}?id=eq.${encodeURIComponent(id)}&select=data&limit=1`)
  return rows[0] ? { id: rows[0].id, ...rows[0].data } : null
}

export async function patchRecord(collection, id, patch) {
  const current = await getRecord(collection, id)
  if (!current) return null
  const updated = { ...current, ...patch }
  await request(`/rest/v1/${encodeURIComponent(collection)}?id=eq.${encodeURIComponent(id)}`, {
    method: "PATCH",
    body: { data: updated },
    headers: { Prefer: "return=minimal" },
  })
  return updated
}

export async function deleteRecord(collection, id) {
  await request(`/rest/v1/${encodeURIComponent(collection)}?id=eq.${encodeURIComponent(id)}`, { method: "DELETE" })
}

export async function uploadBookCover(bookId, filename, bytes, contentType) {
  const extension = contentType === "image/jpeg" ? ".jpg" : contentType === "image/png" ? ".png" : ".webp"
  const safeName = filename.replace(/[^a-zA-Z0-9._-]/g, "_").slice(-120) || `cover${extension}`
  const objectPath = `${bookId}/${Date.now()}-${safeName}`
  await request(`/storage/v1/object/${encodeURIComponent(COVER_BUCKET)}/${objectPath.split("/").map(encodeURIComponent).join("/")}`, {
    method: "POST",
    body: bytes,
    headers: { "Content-Type": contentType, "x-upsert": "false" },
  })
  const publicUrl = `${SUPABASE_URL}/storage/v1/object/public/${encodeURIComponent(COVER_BUCKET)}/${objectPath.split("/").map(encodeURIComponent).join("/")}`
  return { path: objectPath, filename: safeName, url: publicUrl }
}

export async function removeBookCover(objectPath) {
  if (!objectPath) return
  await request(`/storage/v1/object/${encodeURIComponent(COVER_BUCKET)}`, {
    method: "DELETE",
    body: { prefixes: [objectPath] },
  })
}

export async function createSignedEbookUpload(bookId, filename) {
  const safeName = filename.replace(/[^a-zA-Z0-9._-]/g, "_").slice(-120) || "ebook.pdf"
  const objectPath = `${bookId}/${Date.now()}-${randomBytes(6).toString("hex")}-${safeName}`
  const encodedPath = objectPath.split("/").map(encodeURIComponent).join("/")
  const result = await request(`/storage/v1/object/upload/sign/${encodeURIComponent(EBOOK_BUCKET)}/${encodedPath}`, {
    method: "POST",
    body: { upsert: false },
  })
  const signedPath = result?.signedURL || result?.signedUrl || result?.url
  if (!signedPath) throw new Error("Supabase did not return a signed ebook upload URL.")
  const signedUrl = signedPath.startsWith("http")
    ? signedPath
    : `${SUPABASE_URL}/storage/v1${signedPath.startsWith("/") ? signedPath : `/${signedPath}`}`
  return { path: objectPath, filename: safeName, signedUrl }
}

export async function verifyEbookUpload(objectPath) {
  if (!objectPath) throw new Error("Ebook upload path is required.")
  const encodedPath = objectPath.split("/").map(encodeURIComponent).join("/")
  return request(`/storage/v1/object/info/${encodeURIComponent(EBOOK_BUCKET)}/${encodedPath}`)
}

export async function createSignedBookCoverUpload(bookId, filename, contentType) {
  const extension = contentType === "image/jpeg" ? ".jpg" : contentType === "image/png" ? ".png" : ".webp"
  const safeName = filename.replace(/[^a-zA-Z0-9._-]/g, "_").slice(-120) || `cover${extension}`
  const objectPath = `${bookId}/${Date.now()}-${randomBytes(6).toString("hex")}-${safeName}`
  const encodedPath = objectPath.split("/").map(encodeURIComponent).join("/")
  const result = await request(`/storage/v1/object/upload/sign/${encodeURIComponent(COVER_BUCKET)}/${encodedPath}`, {
    method: "POST",
    body: { upsert: false },
  })
  const signedPath = result?.signedURL || result?.signedUrl || result?.url
  if (!signedPath) throw new Error("Supabase did not return a signed cover upload URL.")
  const signedUrl = signedPath.startsWith("http")
    ? signedPath
    : `${SUPABASE_URL}/storage/v1${signedPath.startsWith("/") ? signedPath : `/${signedPath}`}`
  const publicUrl = `${SUPABASE_URL}/storage/v1/object/public/${encodeURIComponent(COVER_BUCKET)}/${encodedPath}`
  return { path: objectPath, filename: safeName, contentType, signedUrl, publicUrl }
}

export async function verifyBookCoverUpload(objectPath) {
  if (!objectPath) throw new Error("Cover upload path is required.")
  const encodedPath = objectPath.split("/").map(encodeURIComponent).join("/")
  return request(`/storage/v1/object/info/${encodeURIComponent(COVER_BUCKET)}/${encodedPath}`)
}
