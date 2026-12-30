import { acquireLocalOwnership } from "../src/local-ownership.ts"
const release = acquireLocalOwnership([process.argv[2]!])
process.send?.("owned")
process.on("message", () => {
  release()
  process.disconnect()
})
