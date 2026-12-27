import { readFileSync, existsSync } from "node:fs"
import path from "node:path"
import { fileURLToPath } from "node:url"

const envPath = path.join(path.dirname(fileURLToPath(import.meta.url)), ".env")
export const ENV_FILE_EXISTS = existsSync(envPath)
const unquote = (value) => {
  if (value.startsWith("'") && value.endsWith("'")) return value.slice(1, -1)
  if (value.startsWith('"') && value.endsWith('"')) return value.slice(1, -1).replace(/\\n/g, "\n")
  return value
}
if (ENV_FILE_EXISTS) {
  for (const line of readFileSync(envPath, "utf8").split(/\r?\n/)) {
    if (/^\s*#/.test(line)) continue
    const match = line.match(/^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*?)\s*$/)
    if (match && !Object.hasOwn(process.env, match[1])) {
      const value = unquote(match[2])
      if (/^(ADMIN_EMAILS|SUPABASE_URL|SUPABASE_ANON_KEY|SUPABASE_SERVICE_ROLE_KEY)\s*:/i.test(value)) continue
      const cleanValue = value.replace(/\s+#.*$/, "").trim()
      if (/^(ADMIN_EMAILS|SUPABASE_URL|SUPABASE_ANON_KEY|SUPABASE_SERVICE_ROLE_KEY)\s*:/i.test(cleanValue)) continue
      process.env[match[1]] = cleanValue
    }
  }
}
