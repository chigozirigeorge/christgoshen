import "./env.js"
import { readFile } from "node:fs/promises"
import path from "node:path"
import { findById, update } from "./db.js"
import { isSupabaseConfigured, uploadEbook } from "./supabase.js"

const [bookId, pdfPath] = process.argv.slice(2)

if (!bookId || !pdfPath) {
  console.error("Usage: npm run ebook:upload -- <book-id> <path-to-pdf>")
  process.exit(1)
}

if (!isSupabaseConfigured()) {
  console.error("Supabase is not configured. Configure server/.env before uploading.")
  process.exit(1)
}

try {
  const book = await findById("books", bookId)
  if (!book) throw new Error(`Book not found: ${bookId}`)
  if (book.format === "physical") throw new Error("Print-only books cannot have an ebook PDF.")

  const resolvedPath = path.resolve(pdfPath)
  const bytes = await readFile(resolvedPath)
  if (bytes.length < 5 || bytes.subarray(0, 5).toString() !== "%PDF-") {
    throw new Error("The selected file is not a PDF.")
  }

  const stored = await uploadEbook(book.id, path.basename(resolvedPath), bytes)
  await update("books", book.id, {
    ebookPath: stored.path,
    ebookFilename: stored.filename,
    ebookUrl: "",
  })

  console.log(`Uploaded ${path.basename(resolvedPath)} for "${book.title}" (${book.id}).`)
  console.log(`Storage path: ${stored.path}`)
} catch (error) {
  console.error(error.message)
  process.exit(1)
}
