import { chmodSync, mkdirSync, realpathSync } from "node:fs"
import { join } from "node:path"
import { DatabaseSync } from "node:sqlite"

// An exclusive transaction on a separate rollback-journal database holds an OS
// lock for the lifetime of the store. Never unlink this file: that splits locks.
export const acquireLocalOwnership = (directories: readonly string[]) => {
  const locks: DatabaseSync[] = []
  const canonical = new Set(
    directories.map((directory) => {
      mkdirSync(directory, { recursive: true, mode: 0o700 })
      return realpathSync(directory)
    }),
  )
  try {
    for (const directory of [...canonical].sort()) {
      const path = join(directory, ".magi-owner.sqlite")
      const lock = new DatabaseSync(path, { timeout: 0 })
      locks.push(lock)
      chmodSync(path, 0o600)
      lock.exec("BEGIN EXCLUSIVE")
    }
  } catch {
    locks.forEach((lock) => lock.close())
    throw new Error("Magi data is already open or cannot be locked. Stop the other Magi process before retrying.")
  }
  return () =>
    locks
      .splice(0)
      .reverse()
      .forEach((lock) => lock.close())
}
