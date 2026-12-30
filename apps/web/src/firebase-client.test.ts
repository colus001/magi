import { afterEach, beforeEach, describe, expect, test, vi } from "vitest"

const firebase = vi.hoisted(() => {
  type User = { readonly uid: string; getIdToken: () => Promise<string> }
  type Auth = { currentUser: User | null; authStateReady: () => Promise<void> }
  const apps: Array<{ name: string }> = []
  const getIdToken = vi.fn(async () => "app-session-token")
  const user = { uid: "fixture-user", getIdToken }
  const users = new Map<string, User>()
  const authByName = new Map<string, Auth>()
  const listeners = new Map<Auth, Set<(user: User | null) => void>>()
  const emitUser = (auth: Auth, user: User | null) => {
    auth.currentUser = user
    listeners.get(auth)?.forEach((listener) => listener(user))
  }
  const getAuth = vi.fn((app: { name: string }) => {
    const existing = authByName.get(app.name)
    if (existing) return existing
    const auth = {
      currentUser: users.get(app.name) ?? null,
      authStateReady: vi.fn(async () => undefined),
    }
    authByName.set(app.name, auth)
    return auth
  })
  return {
    apps,
    authByName,
    getIdToken,
    user,
    users,
    listeners,
    emitUser,
    setCustomParameters: vi.fn(),
    onIdTokenChanged: vi.fn((auth: Auth, listener: (user: User | null) => void) => {
      const subscribers = listeners.get(auth) ?? new Set()
      subscribers.add(listener)
      listeners.set(auth, subscribers)
      listener(auth.currentUser)
      return () => subscribers.delete(listener)
    }),
    signInWithPopup: vi.fn(async (auth: Auth) => {
      emitUser(auth, user)
      return { user }
    }),
    initializeApp: vi.fn((_configuration: unknown, name: string) => {
      const app = { name }
      apps.push(app)
      return app
    }),
    getAuth,
    initializeAuth: vi.fn((app: { name: string }) => getAuth(app)),
    updateCurrentUser: vi.fn(async (auth: Auth, user: User) => emitUser(auth, { ...user })),
    setPersistence: vi.fn(async () => undefined),
    signInWithCustomToken: vi.fn(async (auth: Auth) => {
      auth.currentUser = user
      return { user }
    }),
    signOut: vi.fn(async (auth: Auth) => void (auth.currentUser = null)),
  }
})

vi.mock("firebase/app", () => ({
  getApps: () => firebase.apps,
  initializeApp: firebase.initializeApp,
}))

vi.mock("firebase/auth", () => ({
  GoogleAuthProvider: class {
    setCustomParameters = firebase.setCustomParameters
  },
  browserLocalPersistence: { type: "LOCAL" },
  browserSessionPersistence: { type: "SESSION" },
  createUserWithEmailAndPassword: vi.fn(),
  getAuth: firebase.getAuth,
  initializeAuth: firebase.initializeAuth,
  onIdTokenChanged: firebase.onIdTokenChanged,
  setPersistence: firebase.setPersistence,
  signInWithEmailAndPassword: vi.fn(),
  signInWithCustomToken: firebase.signInWithCustomToken,
  signInWithPopup: firebase.signInWithPopup,
  signOut: firebase.signOut,
  updateCurrentUser: firebase.updateCurrentUser,
}))

import {
  authenticateWithFirebase,
  authenticateWithFirebaseConnection,
  restoreFirebaseSession,
  signOutFirebaseSession,
} from "./firebase-client"

const configuration = {
  apiKey: "fixture-api-key",
  authDomain: "magi.firebaseapp.com",
  projectId: "magi",
  appId: "magi-app",
}

describe("Firebase cloud sessions", () => {
  const diagnosticLog = vi.fn((_prefix: string, _stage: string, _detail: unknown) => undefined)
  beforeEach(() => {
    vi.clearAllMocks()
    vi.spyOn(console, "info").mockImplementation(diagnosticLog)
    vi.spyOn(console, "warn").mockImplementation(diagnosticLog)
    firebase.apps.splice(0)
    firebase.authByName.clear()
    firebase.users.clear()
    firebase.listeners.clear()
  })
  afterEach(() => {
    vi.useRealTimers()
    vi.restoreAllMocks()
  })

  test("keeps sessions isolated by cloud origin", async () => {
    const firstOrigin = "https://first-cloud.example"
    const secondOrigin = "https://second-cloud.example"
    firebase.users.set("magi-https%3A%2F%2Ffirst-cloud.example", firebase.user)
    const first = await restoreFirebaseSession(
      {
        apiKey: "first-api-key",
        authDomain: "first.firebaseapp.com",
        projectId: "first",
        appId: "first-app",
      },
      firstOrigin,
    )
    const second = await restoreFirebaseSession(
      {
        apiKey: "second-api-key",
        authDomain: "second.firebaseapp.com",
        projectId: "second",
        appId: "second-app",
      },
      secondOrigin,
    )

    expect(firebase.initializeApp).toHaveBeenCalledWith(expect.anything(), "magi-https%3A%2F%2Ffirst-cloud.example")
    expect(firebase.initializeApp).toHaveBeenCalledWith(expect.anything(), "magi-https%3A%2F%2Fsecond-cloud.example")
    await expect(first?.getIdToken()).resolves.toBe("app-session-token")
    expect(second).toBeUndefined()
  })

  test("migrates an existing browser-session user only within its cloud scope", async () => {
    const scope = "https://legacy-session.example"
    const legacyName = `magi:${scope}`
    const name = "magi-https%3A%2F%2Flegacy-session.example"
    firebase.users.set(legacyName, firebase.user)

    const restored = await restoreFirebaseSession(configuration, scope)

    await expect(restored?.getIdToken()).resolves.toBe("app-session-token")
    expect(firebase.initializeAuth).toHaveBeenCalledWith({ name: legacyName }, { persistence: { type: "SESSION" } })
    expect(firebase.setPersistence).toHaveBeenCalledWith(firebase.authByName.get(name), { type: "LOCAL" })
    expect(firebase.updateCurrentUser).toHaveBeenCalledWith(firebase.authByName.get(name), firebase.user)
    expect(firebase.authByName.get(legacyName)?.currentUser).toBeNull()
    expect(firebase.signInWithPopup).not.toHaveBeenCalled()
    expect(firebase.signInWithCustomToken).not.toHaveBeenCalled()
    expect(diagnosticLog.mock.calls.map(([, stage]) => stage)).toContain("firebase-session-migrated")
    expect(JSON.stringify(diagnosticLog.mock.calls)).not.toContain("fixture-user")
  })

  test("preserves the legacy session when migration fails and can restore it on retry", async () => {
    const scope = "https://legacy-retry.example"
    firebase.users.set(`magi:${scope}`, firebase.user)
    const failure = { code: "auth/network-request-failed" }
    firebase.updateCurrentUser.mockRejectedValueOnce(failure)

    await expect(restoreFirebaseSession(configuration, scope)).rejects.toBe(failure)
    expect(firebase.authByName.get(`magi:${scope}`)?.currentUser).toBe(firebase.user)
    expect(firebase.signOut).not.toHaveBeenCalled()

    const restored = await restoreFirebaseSession(configuration, scope)
    await expect(restored?.getIdToken()).resolves.toBe("app-session-token")
    expect(firebase.authByName.get(`magi:${scope}`)?.currentUser).toBeNull()
  })

  test("does not replace a current session with a stale legacy user", async () => {
    const scope = "https://current-session.example"
    const staleUser = { ...firebase.user, getIdToken: vi.fn(async () => "stale-token") }
    firebase.users.set("magi-https%3A%2F%2Fcurrent-session.example", firebase.user)
    firebase.users.set(`magi:${scope}`, staleUser)

    const restored = await restoreFirebaseSession(configuration, scope)

    await expect(restored?.getIdToken()).resolves.toBe("app-session-token")
    expect(firebase.updateCurrentUser).not.toHaveBeenCalled()
    expect(firebase.authByName.get(`magi:${scope}`)?.currentUser).toBeNull()
    await restored?.signOut()
    expect(firebase.authByName.get("magi-https%3A%2F%2Fcurrent-session.example")?.currentUser).toBeNull()
  })

  test("exchanges a cloud-issued custom token in the cloud scope", async () => {
    const cloudOrigin = "https://connection-cloud.example"
    const session = await authenticateWithFirebaseConnection(
      {
        apiKey: "firebase-api-key",
        authDomain: "magi.firebaseapp.com",
        projectId: "magi",
        appId: "magi-app",
      },
      cloudOrigin,
      "one-time-custom-token",
    )

    expect(firebase.signInWithCustomToken).toHaveBeenCalledWith(
      firebase.authByName.get("magi-https%3A%2F%2Fconnection-cloud.example"),
      "one-time-custom-token",
    )
    await expect(session.getIdToken()).resolves.toBe("app-session-token")
    expect(firebase.getIdToken).not.toHaveBeenCalledWith(true)
  })

  test("signs out only the requested Firebase scope", async () => {
    const first = "https://signout-first.example"
    const second = "https://signout-second.example"
    firebase.users.set("magi-https%3A%2F%2Fsignout-first.example", firebase.user)
    firebase.users.set("magi-https%3A%2F%2Fsignout-second.example", firebase.user)
    await restoreFirebaseSession(configuration, first)
    await restoreFirebaseSession(configuration, second)

    await signOutFirebaseSession(configuration, first)

    expect(firebase.authByName.get("magi-https%3A%2F%2Fsignout-first.example")?.currentUser).toBeNull()
    expect(firebase.authByName.get("magi-https%3A%2F%2Fsignout-second.example")?.currentUser).toBe(firebase.user)
  })

  test("requests Google account selection without refreshing a newly issued token", async () => {
    const result = await authenticateWithFirebase(configuration, "https://google-selection.example", {
      method: "google",
    })

    expect(firebase.setCustomParameters).toHaveBeenCalledWith({ prompt: "select_account" })
    expect(firebase.signInWithPopup).toHaveBeenCalledOnce()
    const popupAuth = firebase.signInWithPopup.mock.calls[0]![0]
    const name = firebase.apps.find((app) => firebase.authByName.get(app.name) === popupAuth)?.name
    expect(name).toBe("magi-https%3A%2F%2Fgoogle-selection.example")
    // Firebase's hosted callback identifies the auth iframe from apiKey:appName split on ':'.
    expect(`${configuration.apiKey}:${name}`.split(":")).toEqual([configuration.apiKey, name])
    expect(firebase.getIdToken).not.toHaveBeenCalledWith(true)
    await expect(result.getIdToken()).resolves.toBe("app-session-token")
    expect([...firebase.listeners.values()].every((subscribers) => subscribers.size === 0)).toBe(true)
    expect(diagnosticLog.mock.calls.map(([, stage]) => stage)).toContain("firebase-token-ready")
    expect(new Set(diagnosticLog.mock.calls.map(([prefix]) => prefix)).size).toBe(1)
    expect(JSON.stringify(diagnosticLog.mock.calls)).not.toContain("fixture-api-key")
  })

  test("accepts a new user when the popup closes before its token exchange finishes", async () => {
    vi.useFakeTimers()
    const scope = "https://delayed-popup.example"
    firebase.users.set(`magi:${scope}`, { ...firebase.user, getIdToken: vi.fn(async () => "previous-token") })
    firebase.signInWithPopup.mockImplementationOnce(async (auth) => {
      setTimeout(() => firebase.emitUser(auth, firebase.user), 9_000)
      throw { code: "auth/popup-closed-by-user" }
    })
    const result = authenticateWithFirebase(configuration, scope, { method: "google" })
    await vi.advanceTimersByTimeAsync(9_000)

    await expect((await result).getIdToken()).resolves.toBe("app-session-token")
    expect(firebase.signInWithPopup).toHaveBeenCalledOnce()
    expect(vi.getTimerCount()).toBe(0)
    expect([...firebase.listeners.values()].every((subscribers) => subscribers.size === 0)).toBe(true)
    const stages = diagnosticLog.mock.calls.map(([, stage]) => stage)
    expect(stages).toContain("google-popup-failed")
    expect(stages).toContain("firebase-user-event")
    expect(stages).toContain("recovery-result")
    expect(stages).not.toContain("recovery-expired")
    expect(JSON.stringify(diagnosticLog.mock.calls)).not.toContain("previous-token")
  })

  test("does not accept a stale user or retry when no new popup result arrives", async () => {
    vi.useFakeTimers()
    const scope = "https://cancelled-popup.example"
    firebase.users.set(`magi:${scope}`, firebase.user)
    const failure = { code: "auth/popup-closed-by-user" }
    firebase.signInWithPopup.mockRejectedValueOnce(failure)
    const result = authenticateWithFirebase(configuration, scope, { method: "google" })
    const rejected = expect(result).rejects.toEqual(failure)
    await vi.advanceTimersByTimeAsync(10_000)

    await rejected
    expect(firebase.signInWithPopup).toHaveBeenCalledOnce()
    expect(firebase.getIdToken).not.toHaveBeenCalled()
    expect([...firebase.listeners.values()].every((subscribers) => subscribers.size === 0)).toBe(true)
    expect(diagnosticLog.mock.calls.at(-1)).toEqual([
      expect.stringContaining("Magi auth"),
      "attempt-failed",
      expect.objectContaining({ code: "auth/popup-closed-by-user", failedAfter: "recovery-expired" }),
    ])
    expect(vi.getTimerCount()).toBe(0)
  })

  test("can initialize again after a failed persistence setup", async () => {
    const scope = "https://initialization-retry.example"
    const failure = new Error("Storage unavailable")
    firebase.setPersistence.mockRejectedValueOnce(failure)
    await expect(restoreFirebaseSession(configuration, scope)).rejects.toBe(failure)

    await expect(restoreFirebaseSession(configuration, scope)).resolves.toBeUndefined()
    expect(firebase.setPersistence).toHaveBeenCalledTimes(2)
  })

  test("reports popup blocking immediately and removes its token listener", async () => {
    const failure = { code: "auth/popup-blocked" }
    firebase.signInWithPopup.mockRejectedValueOnce(failure)

    await expect(
      authenticateWithFirebase(configuration, "https://blocked-popup.example", { method: "google" }),
    ).rejects.toBe(failure)

    expect(firebase.signInWithPopup).toHaveBeenCalledOnce()
    expect([...firebase.listeners.values()].every((subscribers) => subscribers.size === 0)).toBe(true)
  })

  test("a slow popup reports waiting without cancelling, retrying, or leaking credentials", async () => {
    vi.useFakeTimers()
    let complete = () => undefined
    firebase.signInWithPopup.mockImplementationOnce(
      (auth) =>
        new Promise((resolve) => {
          complete = () => {
            firebase.emitUser(auth, firebase.user)
            resolve({ user: firebase.user })
          }
        }),
    )
    const signingIn = authenticateWithFirebase(configuration, "https://slow-popup.example", { method: "google" })
    await vi.advanceTimersByTimeAsync(120_000)
    expect(diagnosticLog.mock.calls.filter(([, stage]) => stage === "waiting")).toHaveLength(3)
    expect(firebase.signInWithPopup).toHaveBeenCalledOnce()
    complete()
    await expect((await signingIn).getIdToken()).resolves.toBe("app-session-token")
    expect(vi.getTimerCount()).toBe(0)
    for (const value of ["fixture-api-key", "fixture-user", "app-session-token"])
      expect(JSON.stringify(diagnosticLog.mock.calls)).not.toContain(value)
  })
})
