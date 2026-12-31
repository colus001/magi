import { describe, expect, test } from "vitest"
import { createEntityId } from "@magi/chat/contracts"
import type { CloudAuthPlatform, CloudSession } from "../src/cloud-auth"
import { createMobileApi } from "../src/mobile-api"
import { connectServer, normalizeServerOrigin } from "../src/server-connection"
import { publicCloudOrigin } from "@magi/client/server-presets"

const configuration = (origin: string, mode: "local" | "cloud") => ({
  mode,
  server: { origin, mode, name: mode === "local" ? "Device Hub" : "Magi Cloud" },
})
const noCloudSession = () => {
  throw new Error("Local connections must not access Cloud credentials")
}

describe("native server connection", () => {
  test("explicit public Cloud connection follows discovery and preserves cancelled sign-in", async () => {
    expect(publicCloudOrigin).toBe("https://cloud.magi.bvlt.run")
    const calls: string[] = []
    const session: CloudSession = {
      origin: publicCloudOrigin,
      signIn: async () => {
        calls.push("signIn")
        return undefined
      },
      restore: async () => {
        throw new Error("An explicit connection must not silently restore")
      },
      signOut: async () => undefined,
      getAccessToken: async () => {
        throw new Error("Cancelled sign-in must not request an access token")
      },
    }
    const result = await connectServer(publicCloudOrigin, {
      fetch: async (url, init) => {
        expect(url).toBe(`${publicCloudOrigin}/api/auth/config`)
        expect(init.credentials).toBe("omit")
        expect(init.redirect).toBe("error")
        expect(init.headers).toBeUndefined()
        calls.push("discovery")
        return Response.json(configuration(publicCloudOrigin, "cloud"))
      },
      cloudSession: (origin) => {
        expect(origin).toBe(publicCloudOrigin)
        return session
      },
    })
    expect(result).toBeUndefined()
    expect(calls).toEqual(["discovery", "signIn"])
  })

  test("failed custom-server restoration does not fall back to the public Cloud recommendation", async () => {
    const requests: string[] = []
    await expect(
      connectServer(
        "https://personal.example",
        {
          fetch: async (url) => {
            requests.push(url)
            return new Response("Offline", { status: 503 })
          },
          cloudSession: () => {
            throw new Error("Failed discovery must not initialize a Cloud session")
          },
        },
        "restore",
      ),
    ).rejects.toMatchObject({ code: "request_failed" })
    expect(requests).toEqual(["https://personal.example/api/auth/config"])
  })

  test.each(["connect", "restore"] as const)("%s opens loopback Device Hub without authentication", async (intent) => {
    const origin = "http://127.0.0.1:4121"
    const connection = await connectServer(
      origin,
      {
        cloudSession: noCloudSession,
        fetch: async (url, init) => {
          expect(url).toBe(`${origin}/api/auth/config`)
          expect(init.credentials).toBe("omit")
          expect(init.redirect).toBe("error")
          expect(init.headers).toBeUndefined()
          return Response.json(configuration("http://127.0.0.1:3436", "local"))
        },
      },
      intent,
    )
    expect(connection).toEqual({ mode: "local", origin, name: "Device Hub" })
    if (!connection) throw new Error("Expected local connection")
    const requests: string[] = []
    const api = createMobileApi(connection, async (url, init) => {
      expect(new URL(url).origin).toBe(origin)
      expect(init.headers).not.toHaveProperty("authorization")
      expect(init.headers).not.toHaveProperty("cookie")
      expect(init.credentials).toBe("omit")
      expect(init.redirect).toBe("error")
      requests.push(url)
      return url.includes("/events")
        ? new Response("event: heartbeat\ndata: {}\n\n")
        : Response.json({ conversations: [] })
    })
    expect(await api.listConversations()).toEqual([])
    const events: string[] = []
    await api.streamConversation(
      createEntityId(),
      undefined,
      new AbortController().signal,
      () => undefined,
      (event) => events.push(event.event),
    )
    expect(events).toEqual(["heartbeat"])
    expect(requests).toHaveLength(2)
  })

  test.each(["connect", "restore"] as const)("%s on a Cloud uses only that origin's Cloud session", async (intent) => {
    const origin = "https://cloud.example"
    const calls: string[] = []
    const session: CloudSession = {
      origin,
      signIn: async () => {
        calls.push("signIn")
        return { origin }
      },
      restore: async () => {
        calls.push("restore")
        return { origin }
      },
      signOut: async () => {
        calls.push("signOut")
      },
      getAccessToken: async () => {
        calls.push("token")
        return "fixture-cloud-access"
      },
    }
    const connection = await connectServer(
      origin,
      {
        fetch: async (_url, init) => {
          expect(init.headers).toBeUndefined()
          return Response.json(configuration(origin, "cloud"))
        },
        cloudSession: (selected) => {
          expect(selected).toBe(origin)
          return session
        },
      },
      intent,
    )
    expect(connection?.mode).toBe("cloud")
    expect(calls).toEqual([intent === "connect" ? "signIn" : "restore"])
    if (!connection) throw new Error("Expected cloud connection")
    const api = createMobileApi(connection, async (url, init) => {
      expect(new URL(url).origin).toBe(origin)
      expect(init.headers.authorization).toBe("Bearer fixture-cloud-access")
      return Response.json({ conversations: [] })
    })
    await api.listConversations()
    expect(calls.at(-1)).toBe("token")
  })

  test("Cloud requests without an access token do not become anonymous", async () => {
    const api = createMobileApi(
      { mode: "cloud", origin: "https://cloud.example", session: { getAccessToken: async () => undefined } },
      async () => {
        throw new Error("Unauthenticated Cloud requests must not reach the transport")
      },
    )
    await expect(api.listConversations()).rejects.toMatchObject({ code: "reconnect_required" })
  })

  test("Cloud mode on loopback HTTP is rejected before looking up credentials", async () => {
    const origin = "http://127.0.0.1:4121"
    await expect(
      connectServer(origin, {
        cloudSession: noCloudSession,
        fetch: async () => Response.json(configuration(origin, "cloud")),
      }),
    ).rejects.toMatchObject({ code: "https_required" })
  })

  test("HTTPS personal servers can use local mode without Cloud credentials", async () => {
    const origin = "https://hub.example"
    expect(
      await connectServer(origin, {
        cloudSession: noCloudSession,
        fetch: async () => Response.json(configuration(origin, "local")),
      }),
    ).toEqual({ mode: "local", origin, name: "Device Hub" })
  })

  test("failed or invalid discovery never falls back to an anonymous connection", async () => {
    const origin = "http://localhost:4121"
    for (const value of [
      {},
      { ...configuration(origin, "local"), mode: "unknown" },
      { mode: "local", server: { ...configuration(origin, "cloud").server } },
      configuration("https://foreign.example", "cloud"),
      configuration("not a URL", "local"),
    ]) {
      await expect(
        connectServer(origin, {
          cloudSession: noCloudSession,
          fetch: async () => Response.json(value),
        }),
      ).rejects.toMatchObject({ code: "invalid_configuration" })
    }
    for (const fetch of [
      async () => {
        throw new TypeError("Offline")
      },
      async () => new Response("Unavailable", { status: 503 }),
      async () => new Response("Not JSON"),
    ] satisfies Array<CloudAuthPlatform["fetch"]>) {
      await expect(connectServer(origin, { fetch, cloudSession: noCloudSession })).rejects.toMatchObject({
        code: "request_failed",
      })
    }
  })

  test("accepts only complete HTTPS origins or loopback HTTP", () => {
    for (const origin of ["http://127.0.0.1:4121", "http://localhost:4121", "http://[::1]:4121", "https://hub.example"])
      expect(normalizeServerOrigin(origin)).toBe(origin)
    for (const origin of [
      "http://192.168.1.2:4121",
      "http://cloud.example",
      "https://user:pass@hub.example",
      "http://127.0.0.1:4121/path",
      "https://hub.example?query=1",
      "https://hub.example#fragment",
      "file:///tmp/server",
    ])
      expect(() => normalizeServerOrigin(origin)).toThrow()
  })
})
