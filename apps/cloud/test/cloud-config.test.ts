import { Buffer } from "node:buffer"
import { describe, expect, test } from "vitest"
import { readCloudConfiguration } from "../src/cloud-config"

const valid = {
  MAGI_CLOUD_ORIGIN: "https://magi.example",
  MAGI_CLOUD_POSTGRES_URL: "postgresql://user:password@database.example/magi",
  MAGI_CLOUD_CREDENTIAL_KEY: Buffer.alloc(32, 7).toString("base64"),
  MAGI_CLOUD_ATTACHMENT_DIR: "/var/lib/magi/attachments",
  MAGI_FIREBASE_API_KEY: "firebase-api-key",
  MAGI_FIREBASE_AUTH_DOMAIN: "magi.example",
  MAGI_FIREBASE_PROJECT_ID: "magi-project",
  MAGI_FIREBASE_APP_ID: "firebase-app-id",
}

describe("cloud configuration", () => {
  test("parses required deployment values and bounded runtime settings", () => {
    expect(
      readCloudConfiguration({
        ...valid,
        PORT: "4700",
        MAGI_CLOUD_PORT: "4800",
        MAGI_CLOUD_ALLOWED_HOSTS: "health.internal,magi-alt.example",
        MAGI_CLOUD_ALLOWED_ORIGINS: "https://admin.example, https://magi.example",
        MAGI_CLOUD_MAX_RUNTIMES: "12",
        MAGI_CLOUD_RUNTIME_IDLE_SECONDS: "300",
        MAGI_CLOUD_MAX_CONCURRENT_REQUESTS: "100",
        MAGI_CLOUD_MAX_CONCURRENT_REQUESTS_PER_USER: "20",
        MAGI_CLOUD_MAX_CONCURRENT_RUNS: "6",
        MAGI_CLOUD_MAX_CONCURRENT_RUNS_PER_USER: "2",
        MAGI_CLOUD_MAX_CONCURRENT_TOOLS: "7",
        MAGI_CLOUD_MAX_CONCURRENT_TOOLS_PER_USER: "3",
        MAGI_CLOUD_MAX_CONCURRENT_STORAGE: "4",
        MAGI_CLOUD_MAX_CONCURRENT_STORAGE_PER_USER: "2",
        MAGI_CLOUD_MAX_ATTACHMENT_BYTES_PER_USER: "1000000",
        MAGI_CLOUD_MAX_ATTACHMENTS_PER_USER: "100",
        MAGI_MAX_VIDEO_BYTES: "100000000",
        MAGI_MEDIA_RETENTION_SECONDS: "3600",
      }),
    ).toMatchObject({
      hostname: "0.0.0.0",
      port: 4800,
      origin: "https://magi.example",
      allowedHosts: ["magi.example", "127.0.0.1", "localhost", "[::1]", "health.internal", "magi-alt.example"],
      allowedOrigins: ["https://magi.example", "https://admin.example"],
      schema: "magi",
      maxRuntimes: 12,
      runtimeIdleMs: 300_000,
      maxConcurrentRequests: 100,
      maxConcurrentRequestsPerUser: 20,
      maxConcurrentRuns: 6,
      maxConcurrentRunsPerUser: 2,
      maxConcurrentTools: 7,
      maxConcurrentToolsPerUser: 3,
      maxConcurrentStorage: 4,
      maxConcurrentStoragePerUser: 2,
      maxAttachmentBytesPerUser: 1_000_000,
      maxAttachmentsPerUser: 100,
      maxVideoBytes: 100_000_000,
      mediaRetentionSeconds: 3600,
    })
  })

  test.each([
    ["missing origin", { ...valid, MAGI_CLOUD_ORIGIN: undefined }],
    ["origin path", { ...valid, MAGI_CLOUD_ORIGIN: "https://magi.example/path" }],
    ["insecure public origin", { ...valid, MAGI_CLOUD_ORIGIN: "http://magi.example" }],
    ["non-PostgreSQL database", { ...valid, MAGI_CLOUD_POSTGRES_URL: "https://database.example" }],
    ["short encryption key", { ...valid, MAGI_CLOUD_CREDENTIAL_KEY: Buffer.alloc(16).toString("base64") }],
    ["invalid schema", { ...valid, MAGI_CLOUD_POSTGRES_SCHEMA: "public" }],
    ["invalid capacity", { ...valid, MAGI_CLOUD_MAX_RUNTIMES: "0" }],
    ["invalid request capacity", { ...valid, MAGI_CLOUD_MAX_CONCURRENT_REQUESTS: "0" }],
    ["invalid attachment quota", { ...valid, MAGI_CLOUD_MAX_ATTACHMENT_BYTES_PER_USER: "0" }],
    ["invalid video limit", { ...valid, MAGI_MAX_VIDEO_BYTES: "0" }],
    ["unbounded video limit", { ...valid, MAGI_MAX_VIDEO_BYTES: "2000000001" }],
    ["invalid retention", { ...valid, MAGI_MEDIA_RETENTION_SECONDS: "0" }],
    ["unbounded retention", { ...valid, MAGI_MEDIA_RETENTION_SECONDS: "31536001" }],
  ])("fails closed for %s", (_label, environment) => {
    expect(() => readCloudConfiguration(environment)).toThrow()
  })
})
