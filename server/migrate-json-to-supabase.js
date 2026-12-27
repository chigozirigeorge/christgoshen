import "./env.js"
import { readFileSync } from "node:fs"
import path from "node:path"
import { fileURLToPath } from "node:url"
import { insertRecord, isSupabaseConfigured, listRecords } from "./supabase.js"

if (!isSupabaseConfigured()) {
  throw new Error("Configure Supabase environment variables in server/.env first.")
}

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const local = JSON.parse(readFileSync(path.join(__dirname, "db.json"), "utf8"))

for (const collection of ["audio", "gallery", "books"]) {
  const existing = new Set((await listRecords(collection)).map((item) => item.id))
  const records = (local[collection] || []).map((item) => {
    if (collection !== "books") return item
    const { ebookUrl, ...book } = item
    return { ...book, ebookUrl: "", ebookPath: "", ebookFilename: "" }
  })
  let added = 0
  for (const record of records) {
    if (existing.has(record.id)) continue
    await insertRecord(collection, record)
    added += 1
  }
  console.log(`${collection}: imported ${added}; skipped ${records.length - added} already present`)
}
console.log("Orders were not migrated: the JSON file contains demo/test transactions, not verified paid sales.")
