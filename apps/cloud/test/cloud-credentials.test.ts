import { randomBytes } from "node:crypto"
import { Pool } from "pg"
import { afterEach, describe, expect, test } from "vitest"
import { CloudCredentialDatabase } from "../src/cloud-credentials"
import { CloudProviderAuthStore, createCloudProviderAuth } from "../src/provider-auth"
import { createCloudResearchAuth } from "../src/research-auth"

const url = process.env.MAGI_TEST_POSTGRES_URL
const suite = describe.skipIf(!url)("cloud credentials", () => {
  const schemas: string[] = []
  const databases: CloudCredentialDatabase[] = []
  const key = randomBytes(32)

  afterEach(async () => {
    await Promise.all(databases.splice(0).map((database) => database.close()))
    if (!url) return
    const pool = new Pool({ connectionString: url })
    try {
      for (const schema of schemas.splice(0)) await pool.query(`DROP SCHEMA "${schema}" CASCADE`)
    } finally {
      await pool.end()
    }
  })

  const database = async (ownerId: string, masterKey = key) => {
    const schema = `magi_test_${randomBytes(8).toString("hex")}`
    schemas.push(schema)
    const value = await CloudCredentialDatabase.create({ connectionString: url, schema, ownerId, masterKey })
    databases.push(value)
    return { value, schema }
  }

  test("encrypts, scopes, updates, removes, and projects credentials without environment fallback", async () => {
    const { value: first, schema: firstSchema } = await database("user-a")
    const { value: second } = await database("user-b")
    const provider = await createCloudProviderAuth(first)
    const research = await createCloudResearchAuth(first)
    await provider.set("openai", { type: "api", key: "provider-secret" })
    await research.set("research-secret")
    expect(provider.statuses()[0]).toEqual({
      provider: "openai",
      configured: true,
      source: "stored",
      authentication: "api-key",
    })
    expect(provider.configurations().openai).toEqual({ apiKey: "provider-secret" })
    expect(research.status()).toEqual({ provider: "exa", configured: true, source: "stored" })
    const inspection = new Pool({ connectionString: url })
    try {
      const rows = await inspection.query(`SELECT ciphertext::text FROM "${firstSchema}".magi_cloud_credentials`)
      expect(JSON.stringify(rows.rows)).not.toContain("provider-secret")
    } finally {
      await inspection.end()
    }
    await provider.set("openai", { type: "api", key: "replacement-secret" })
    expect(provider.get("openai")).toMatchObject({ key: "replacement-secret" })
    await provider.remove("openai")
    await research.remove()
    expect(provider.statuses()[0]).toEqual({ provider: "openai", configured: false })
    expect(research.status()).toEqual({ provider: "exa", configured: false })
    const other = await createCloudProviderAuth(second)
    expect(other.get("openai")).toBeUndefined()
  })

  test("rejects a wrong key and authenticated context without revealing secrets", async () => {
    const { value: owner, schema } = await database("owner")
    await owner.set("research:exa", "top-secret")
    const wrongKey = await CloudCredentialDatabase.create({
      connectionString: url,
      schema,
      ownerId: "owner",
      masterKey: randomBytes(32),
    })
    databases.push(wrongKey)
    await expect(wrongKey.load()).rejects.toThrow("Cloud credentials are unavailable")
    const differentOwner = await CloudCredentialDatabase.create({
      connectionString: url,
      schema,
      ownerId: "different",
      masterKey: key,
    })
    databases.push(differentOwner)
    const pool = new Pool({ connectionString: url })
    try {
      await pool.query(`UPDATE "${schema}".magi_cloud_credentials SET credential_kind = $1`, ["tampered"])
      const row = (await pool.query(`SELECT nonce, ciphertext FROM "${schema}".magi_cloud_credentials`)).rows[0]
      await pool.query(
        `INSERT INTO "${schema}".magi_cloud_credentials (owner_id, credential_kind, nonce, ciphertext) VALUES ($1, $2, $3, $4)`,
        ["different", "research:exa", row.nonce, row.ciphertext],
      )
    } finally {
      await pool.end()
    }
    await expect(differentOwner.load()).rejects.toThrow("Cloud credentials are unavailable")
    await expect(wrongKey.load()).rejects.not.toThrow("top-secret")
  })

  test("scopes ChatGPT model discovery to each owner's credentials and invalidates on disconnect", async () => {
    const { value: first } = await database("user-a")
    const { value: second } = await database("user-b")
    const options = {
      fetchOpenAIModels: async (_url: Parameters<typeof fetch>[0], init?: RequestInit) => {
        const account = new Headers(init?.headers).get("chatgpt-account-id")
        return Response.json({
          models: [{ slug: `model-${account}`, display_name: "Account model", visibility: "list" }],
        })
      },
    }
    const owner = await CloudProviderAuthStore.create(first, options)
    const other = await CloudProviderAuthStore.create(second, options)
    for (const [auth, accountId] of [
      [owner, "a"],
      [other, "b"],
    ] as const)
      await auth.set("openai", {
        type: "oauth",
        methodId: "chatgpt-headless",
        access: `access-${accountId}`,
        refresh: `refresh-${accountId}`,
        accountId,
        expires: Date.now() + 60_000,
      })
    expect(await owner.isModelAllowed({ provider: "openai", model: "model-a" })).toBe(true)
    expect(await other.isModelAllowed({ provider: "openai", model: "model-a" })).toBe(false)
    expect(await other.isModelAllowed({ provider: "openai", model: "model-b" })).toBe(true)
    await owner.remove("openai")
    expect(await owner.openAIModels()).toBeUndefined()
    expect((await other.openAIModels())?.models[0]?.id).toBe("model-b")
    other.clear()
    expect(await other.openAIModels()).toBeUndefined()
  })
})

void suite
