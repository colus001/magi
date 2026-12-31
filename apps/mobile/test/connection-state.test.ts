import { expect, test } from "vitest"
import { previousCloudOrigin, publicCloudOrigin } from "@magi/client/server-presets"
import { createConnectionState } from "../src/connection-state"
import { CloudSignInError } from "../src/cloud-auth"
import { connectServer, type ServerConnection } from "../src/server-connection"

const origin = "http://127.0.0.1:4121"
const local: ServerConnection = { mode: "local", origin, name: "Device Hub" }
const deferred = <Value>() => {
  let resolve!: (value: Value) => void
  const promise = new Promise<Value>((done) => {
    resolve = done
  })
  return { promise, resolve }
}

test("cold start stays on loading through secure storage and discovery, then enters chat without onboarding", async () => {
  const saved = deferred<string | null>()
  const discovery = deferred<Response>()
  const phases: string[] = []
  let requests = 0
  const controller = createConnectionState({
    getSelection: () => saved.promise,
    saveSelection: async () => {
      throw new Error("Restore must not rewrite selection")
    },
    removeSelection: async () => {
      throw new Error("Restore must not delete selection")
    },
    connect: (address, intent) => {
      expect(address).toBe(origin)
      expect(intent).toBe("restore")
      return connectServer(
        address,
        {
          fetch: async () => {
            requests++
            return discovery.promise
          },
          cloudSession: () => {
            throw new Error("Local restore must not create an auth session")
          },
        },
        intent,
      )
    },
  })
  controller.subscribe(() => phases.push(controller.getSnapshot().phase))
  expect(controller.getSnapshot()).toEqual({ phase: "restoring", busy: true })
  const restoring = controller.restore()
  expect(requests).toBe(0)
  saved.resolve(origin)
  await Promise.resolve()
  expect(controller.getSnapshot()).toMatchObject({ phase: "restoring", savedOrigin: origin, busy: true })
  discovery.resolve(Response.json({ mode: "local", server: { origin, name: "Device Hub", mode: "local" } }))
  await restoring
  expect(controller.getSnapshot()).toMatchObject({ phase: "connected", connection: local, busy: false })
  expect(phases).not.toContain("onboarding")
  expect(requests).toBe(1)
})

test("first launch shows onboarding only after storage confirms that no server is saved", async () => {
  let contacted = false
  const controller = createConnectionState({
    getSelection: async () => null,
    saveSelection: async () => undefined,
    removeSelection: async () => undefined,
    connect: async () => {
      contacted = true
      return local
    },
  })
  await controller.restore()
  expect(controller.getSnapshot()).toMatchObject({ phase: "onboarding", busy: false })
  expect(contacted).toBe(false)
})

test("offline recovery retries only the saved origin and keeps selection until an explicit server change", async () => {
  const requests: string[] = []
  let removed = 0
  const controller = createConnectionState({
    getSelection: async () => origin,
    saveSelection: async () => undefined,
    removeSelection: async () => {
      removed++
    },
    connect: async (address) => {
      requests.push(address)
      if (requests.length === 1) throw new Error("Offline")
      return local
    },
  })
  await controller.restore()
  expect(controller.getSnapshot()).toMatchObject({ phase: "recovery", savedOrigin: origin, busy: false })
  expect(removed).toBe(0)
  await controller.restore()
  expect(requests).toEqual([origin, origin])
  expect(controller.getSnapshot().connection).toEqual(local)
  await controller.changeServer()
  expect(removed).toBe(1)
  expect(controller.getSnapshot()).toMatchObject({ phase: "onboarding", connection: undefined, savedOrigin: undefined })
})

test("missing Cloud credentials require explicit sign-in and cancelled approval preserves recovery", async () => {
  const intents: string[] = []
  let writes = 0
  const controller = createConnectionState({
    getSelection: async () => "https://private.example",
    saveSelection: async () => {
      writes++
    },
    removeSelection: async () => {
      throw new Error("Recovery must preserve selection")
    },
    connect: async (_origin, intent) => {
      intents.push(intent)
      return undefined
    },
  })
  await controller.restore()
  expect(controller.getSnapshot().error).toMatchObject({ code: "reconnect_required" })
  expect(controller.getSnapshot().phase).toBe("recovery")
  expect(intents).toEqual(["restore"])
  await controller.connect("https://private.example")
  expect(intents).toEqual(["restore", "connect"])
  expect(controller.getSnapshot()).toMatchObject({
    phase: "recovery",
    savedOrigin: "https://private.example",
    busy: false,
  })
  expect(controller.getSnapshot().error).toBeInstanceOf(CloudSignInError)
  expect(writes).toBe(0)
})

test("a retired Cloud origin stays selected until an explicit connection succeeds", async () => {
  const requests: string[] = []
  let saved = previousCloudOrigin
  const controller = createConnectionState({
    getSelection: async () => saved,
    saveSelection: async (origin) => {
      saved = origin
    },
    removeSelection: async () => {
      throw new Error("Unexpected selection removal")
    },
    connect: async (origin, intent) => {
      requests.push(`${intent} ${origin}`)
      if (origin === previousCloudOrigin) throw new Error("Gone")
      return undefined
    },
  })
  await controller.restore()
  expect(requests).toEqual([`restore ${previousCloudOrigin}`])
  await controller.connect(publicCloudOrigin)
  expect(requests).toEqual([`restore ${previousCloudOrigin}`, `connect ${publicCloudOrigin}`])
  expect(saved).toBe(previousCloudOrigin)
  expect(controller.getSnapshot()).toMatchObject({ phase: "recovery", savedOrigin: previousCloudOrigin })
})

test("storage failures are recoverable without silently treating the device as unconfigured", async () => {
  let attempts = 0
  const controller = createConnectionState({
    getSelection: async () => {
      if (!attempts++) throw new Error("Secure storage unavailable")
      return origin
    },
    saveSelection: async () => undefined,
    removeSelection: async () => undefined,
    connect: async () => local,
  })
  await controller.restore()
  expect(controller.getSnapshot().phase).toBe("recovery")
  await controller.restore()
  expect(controller.getSnapshot().phase).toBe("connected")
})

test("late restoration cannot replace a disposed connection owner", async () => {
  const response = deferred<ServerConnection>()
  const controller = createConnectionState({
    getSelection: async () => origin,
    saveSelection: async () => undefined,
    removeSelection: async () => undefined,
    connect: () => response.promise,
  })
  const restoring = controller.restore()
  await Promise.resolve()
  controller.dispose()
  response.resolve(local)
  await restoring
  expect(controller.getSnapshot().connection).toBeUndefined()
})

test("failed Cloud revocation keeps the connection selected; successful retry revokes before clearing selection", async () => {
  const events: string[] = []
  let fail = true
  const cloudOrigin = "https://private.example"
  const cloud: ServerConnection = {
    mode: "cloud",
    origin: cloudOrigin,
    name: "Private cloud",
    session: {
      origin: cloudOrigin,
      signIn: async () => undefined,
      restore: async () => undefined,
      getAccessToken: async () => undefined,
      signOut: async () => {
        events.push("revoke")
        if (fail) throw new Error("Offline")
      },
    },
  }
  const controller = createConnectionState({
    getSelection: async () => cloudOrigin,
    saveSelection: async () => undefined,
    removeSelection: async () => {
      events.push("clear-selection")
    },
    connect: async () => cloud,
  })
  await controller.restore()
  await expect(controller.disconnect()).rejects.toThrow("Offline")
  expect(controller.getSnapshot()).toMatchObject({ phase: "connected", connection: cloud, busy: false })
  expect(events).toEqual(["revoke"])
  fail = false
  await controller.disconnect()
  expect(events).toEqual(["revoke", "revoke", "clear-selection"])
  expect(controller.getSnapshot()).toMatchObject({
    phase: "onboarding",
    connection: undefined,
    savedOrigin: undefined,
    busy: false,
  })
})

test("a new connection enters chat only after selection is durably saved", async () => {
  const saved = deferred<void>()
  const controller = createConnectionState({
    getSelection: async () => null,
    saveSelection: () => saved.promise,
    removeSelection: async () => undefined,
    connect: async () => local,
  })
  await controller.restore()
  const connecting = controller.connect(origin)
  await Promise.resolve()
  expect(controller.getSnapshot()).toMatchObject({ phase: "onboarding", busy: true })
  expect(controller.getSnapshot().connection).toBeUndefined()
  saved.resolve()
  await connecting
  expect(controller.getSnapshot()).toMatchObject({
    phase: "connected",
    connection: local,
    savedOrigin: origin,
    busy: false,
  })
})
