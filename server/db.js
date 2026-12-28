import { readFileSync, writeFileSync, existsSync } from "fs"
import path from "path"
import { fileURLToPath } from "url"
import {
  deleteRecord,
  getRecord,
  hasSupabaseSettings,
  insertRecord,
  isSupabaseConfigured,
  listRecords,
  patchRecord,
} from "./supabase.js"

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const DB_PATH = path.join(__dirname, "db.json")

const seed = {
  audio: [],
  books: [],
  orders: [],
  donations: [],
  gallery: [],
}

function load() {
  if (!existsSync(DB_PATH)) {
    writeFileSync(DB_PATH, JSON.stringify(seed, null, 2))
  }
  return JSON.parse(readFileSync(DB_PATH, "utf-8"))
}

function save(data) {
  writeFileSync(DB_PATH, JSON.stringify(data, null, 2))
}

export async function getAll(collection) {
  if (hasSupabaseSettings() && !isSupabaseConfigured()) throw new Error("Supabase settings are incomplete; refusing local JSON fallback.")
  if (isSupabaseConfigured()) return listRecords(collection)
  const data = load()
  return data[collection] ?? []
}

export async function insert(collection, item) {
  if (hasSupabaseSettings() && !isSupabaseConfigured()) throw new Error("Supabase settings are incomplete; refusing local JSON fallback.")
  if (isSupabaseConfigured()) return insertRecord(collection, item)
  const data = load()
  data[collection] = data[collection] ?? []
  data[collection].unshift(item)
  save(data)
  return item
}

export async function remove(collection, id) {
  if (hasSupabaseSettings() && !isSupabaseConfigured()) throw new Error("Supabase settings are incomplete; refusing local JSON fallback.")
  if (isSupabaseConfigured()) return deleteRecord(collection, id)
  const data = load()
  data[collection] = (data[collection] ?? []).filter((x) => x.id !== id)
  save(data)
}

export async function findById(collection, id) {
  if (hasSupabaseSettings() && !isSupabaseConfigured()) throw new Error("Supabase settings are incomplete; refusing local JSON fallback.")
  if (isSupabaseConfigured()) return getRecord(collection, id)
  return (await getAll(collection)).find((x) => x.id === id) ?? null
}

export async function update(collection, id, patch) {
  if (hasSupabaseSettings() && !isSupabaseConfigured()) throw new Error("Supabase settings are incomplete; refusing local JSON fallback.")
  if (isSupabaseConfigured()) return patchRecord(collection, id, patch)
  const data = load()
  const items = data[collection] ?? []
  const index = items.findIndex((x) => x.id === id)
  if (index === -1) return null
  items[index] = { ...items[index], ...patch }
  data[collection] = items
  save(data)
  return items[index]
}
