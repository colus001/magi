import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto"
import { Pool, type PoolConfig } from "pg"

export interface CloudCredentialDatabaseOptions {
  readonly connectionString?: string
  readonly poolConfig?: PoolConfig
  readonly schema?: string
  readonly ownerId: string
  readonly masterKey: Uint8Array
}

export class CloudCredentialError extends Error {
  readonly code = "cloud_credential_error"

  constructor(message = "Cloud credentials are unavailable") {
    super(message)
    this.name = "CloudCredentialError"
  }
}

export class CloudCredentialDatabase {
  static async create(options: CloudCredentialDatabaseOptions): Promise<CloudCredentialDatabase> {
    const schema = validateSchema(options.schema ?? "magi")
    if (!options.ownerId.trim()) throw new TypeError("ownerId must not be empty")
    if (options.masterKey.byteLength !== 32) throw new TypeError("masterKey must be exactly 32 bytes")
    const bootstrap = new Pool({ connectionString: options.connectionString, ...options.poolConfig })
    try {
      const client = await bootstrap.connect()
      try {
        await client.query("BEGIN")
        await client.query("SELECT pg_advisory_xact_lock(hashtextextended($1, 0))", [`magi:credentials:${schema}`])
        await client.query(`CREATE SCHEMA IF NOT EXISTS "${schema}"`)
        await client.query(
          `CREATE TABLE IF NOT EXISTS "${schema}".magi_cloud_credentials (
            owner_id text NOT NULL,
            credential_kind text NOT NULL,
            nonce bytea NOT NULL,
            ciphertext bytea NOT NULL,
            updated_at timestamptz NOT NULL DEFAULT now(),
            PRIMARY KEY (owner_id, credential_kind)
          )`,
        )
        await client.query("COMMIT")
      } catch (error) {
        await client.query("ROLLBACK").catch(() => undefined)
        throw error
      } finally {
        client.release()
      }
    } catch {
      throw new CloudCredentialError()
    } finally {
      await bootstrap.end()
    }

    const database = new CloudCredentialDatabase(options, schema)
    return database
  }

  readonly #pool: Pool
  readonly #ownerId: string
  readonly #masterKey: Buffer
  readonly #schema: string
  #closed = false

  private constructor(options: CloudCredentialDatabaseOptions, schema: string) {
    this.#pool = new Pool({ connectionString: options.connectionString, ...options.poolConfig })
    this.#pool.on("error", () => undefined)
    this.#ownerId = options.ownerId
    this.#masterKey = Buffer.from(options.masterKey)
    this.#schema = schema
  }

  async load(): Promise<ReadonlyMap<string, string>> {
    try {
      const result = await this.#pool.query<{ credential_kind: string; nonce: Buffer; ciphertext: Buffer }>(
        `SELECT credential_kind, nonce, ciphertext FROM "${this.#schema}".magi_cloud_credentials WHERE owner_id = $1`,
        [this.#ownerId],
      )
      const values = new Map<string, string>()
      for (const row of result.rows)
        values.set(row.credential_kind, this.#decrypt(row.credential_kind, row.nonce, row.ciphertext))
      return values
    } catch {
      throw new CloudCredentialError()
    }
  }

  async set(kind: string, value: string): Promise<void> {
    const encrypted = this.#encrypt(kind, value)
    try {
      await this.#pool.query(
        `INSERT INTO "${this.#schema}".magi_cloud_credentials (owner_id, credential_kind, nonce, ciphertext)
         VALUES ($1, $2, $3, $4)
         ON CONFLICT (owner_id, credential_kind) DO UPDATE SET nonce = EXCLUDED.nonce, ciphertext = EXCLUDED.ciphertext, updated_at = now()`,
        [this.#ownerId, kind, encrypted.nonce, encrypted.ciphertext],
      )
    } catch {
      throw new CloudCredentialError()
    }
  }

  async remove(kind: string): Promise<void> {
    try {
      await this.#pool.query(
        `DELETE FROM "${this.#schema}".magi_cloud_credentials WHERE owner_id = $1 AND credential_kind = $2`,
        [this.#ownerId, kind],
      )
    } catch {
      throw new CloudCredentialError()
    }
  }

  async close(): Promise<void> {
    if (this.#closed) return
    this.#closed = true
    try {
      await this.#pool.end()
    } finally {
      this.#masterKey.fill(0)
    }
  }

  #encrypt(kind: string, value: string) {
    const nonce = randomBytes(12)
    const cipher = createCipheriv("aes-256-gcm", this.#masterKey, nonce)
    cipher.setAAD(Buffer.from(`${this.#ownerId}\0${kind}`, "utf8"))
    const ciphertext = Buffer.concat([cipher.update(value, "utf8"), cipher.final(), cipher.getAuthTag()])
    return { nonce, ciphertext }
  }

  #decrypt(kind: string, nonce: Uint8Array, ciphertext: Uint8Array) {
    try {
      if (ciphertext.byteLength < 16) throw new Error("invalid ciphertext")
      const decipher = createDecipheriv("aes-256-gcm", this.#masterKey, nonce)
      decipher.setAAD(Buffer.from(`${this.#ownerId}\0${kind}`, "utf8"))
      decipher.setAuthTag(ciphertext.slice(-16))
      return Buffer.concat([decipher.update(ciphertext.slice(0, -16)), decipher.final()]).toString("utf8")
    } catch {
      throw new CloudCredentialError()
    }
  }
}

export const createCloudCredentialDatabase = (options: CloudCredentialDatabaseOptions) =>
  CloudCredentialDatabase.create(options)

const validateSchema = (schema: string) => {
  if (!/^[a-z_][a-z0-9_]{0,62}$/.test(schema) || schema === "public" || schema.startsWith("pg_"))
    throw new TypeError("Invalid PostgreSQL schema name")
  return schema
}
