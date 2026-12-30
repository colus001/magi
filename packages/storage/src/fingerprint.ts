import { createHash } from "node:crypto"

export const fingerprint = (value: unknown) => createHash("sha256").update(canonicalJson(value)).digest("hex")

export function canonicalJson(value: unknown): string {
  if (value === undefined) throw new TypeError("Cannot canonicalize undefined")
  if (value === null || typeof value !== "object") {
    const encoded = JSON.stringify(value)
    if (encoded === undefined) throw new TypeError(`Cannot canonicalize ${typeof value}`)
    return encoded
  }
  if (Array.isArray(value))
    return `[${value.map((entry) => (entry === undefined ? "null" : canonicalJson(entry))).join(",")}]`
  return `{${Object.entries(value)
    .filter(([, entry]) => entry !== undefined)
    .sort(([left], [right]) => (left < right ? -1 : left > right ? 1 : 0))
    .map(([key, entry]) => `${JSON.stringify(key)}:${canonicalJson(entry)}`)
    .join(",")}}`
}
