import { readFileSync } from "node:fs"

export const prompt = (name: string) => readFileSync(new URL(`../prompts/${name}.txt`, import.meta.url), "utf8").trim()
