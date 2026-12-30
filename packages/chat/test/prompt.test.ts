import { mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { pathToFileURL } from "node:url"
import { expect, test } from "vitest"
import { loadPromptResources } from "../src/prompt"

test("running code keeps one immutable prompt contract while a new load sees edited resources", () => {
  const directory = mkdtempSync(join(tmpdir(), "magi-prompt-contract-"))
  try {
    writeFileSync(join(directory, "contract.txt"), "Format A\n")
    const resources = loadPromptResources(pathToFileURL(`${directory}/`))
    expect(resources("contract")).toBe("Format A")
    writeFileSync(join(directory, "contract.txt"), "Format B\n")
    writeFileSync(join(directory, "new.txt"), "New contract\n")
    expect(resources("contract")).toBe("Format A")
    expect(() => resources("new")).toThrow("Unknown prompt resource")
    expect(() => resources("../contract")).toThrow("Unknown prompt resource")
    const restarted = loadPromptResources(pathToFileURL(`${directory}/`))
    expect(restarted("contract")).toBe("Format B")
    expect(restarted("new")).toBe("New contract")
  } finally {
    rmSync(directory, { recursive: true, force: true })
  }
})
