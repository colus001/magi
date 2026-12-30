import { readFileSync, readdirSync } from "node:fs"

export const loadPromptResources = (directory: URL) => {
  const resources = new Map(
    readdirSync(directory)
      .filter((name) => name.endsWith(".txt"))
      .map((name) => [name.slice(0, -4), readFileSync(new URL(name, directory), "utf8").trim()]),
  )
  return (name: string) => {
    const text = resources.get(name)
    if (text === undefined) throw new Error(`Unknown prompt resource: ${name}`)
    return text
  }
}

// Running code must not pick up a newer on-disk prompt contract without a restart.
export const prompt = loadPromptResources(new URL("../prompts/", import.meta.url))
