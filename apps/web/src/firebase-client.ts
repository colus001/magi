import { getApps, initializeApp, type FirebaseOptions } from "firebase/app"
import {
  GoogleAuthProvider,
  browserLocalPersistence,
  browserSessionPersistence,
  createUserWithEmailAndPassword,
  getAuth,
  initializeAuth,
  onIdTokenChanged,
  setPersistence,
  signInWithEmailAndPassword,
  signInWithCustomToken,
  signInWithPopup,
  signOut,
  updateCurrentUser,
  type Auth,
  type User,
} from "firebase/auth"
import { createAuthDiagnostics, type AuthDiagnostics } from "./auth-diagnostics"

export type FirebaseSignIn =
  | { readonly method: "google" }
  | { readonly method: "email"; readonly email: string; readonly password: string; readonly create: boolean }

export interface FirebaseSession {
  readonly getIdToken: () => Promise<string>
  readonly signOut: () => Promise<void>
}

const authByScope = new Map<string, Promise<Auth>>()

const configuredAuth = (configuration: FirebaseOptions, scope: string, diagnostics: AuthDiagnostics) => {
  const existing = authByScope.get(scope)
  const stopWaiting = diagnostics.wait("firebase-initializing", {
    reused: Boolean(existing),
    crossOriginAuthDomain: typeof window !== "undefined" && configuration.authDomain !== window.location.host,
  })
  const configured = existing ?? configureAuth(configuration, scope, diagnostics)
  if (!existing) {
    authByScope.set(scope, configured)
    void configured.catch(() => {
      if (authByScope.get(scope) === configured) authByScope.delete(scope)
    })
  }
  return configured
    .then((auth) => {
      diagnostics.step("firebase-ready", { hasUser: Boolean(auth.currentUser) })
      return auth
    })
    .finally(stopWaiting)
}

const configureAuth = async (configuration: FirebaseOptions, scope: string, diagnostics: AuthDiagnostics) => {
  // The hosted popup helper splits apiKey:appName on colons when finding the opener's auth iframe.
  const name = `magi-${encodeURIComponent(scope)}`
  const app = getApps().find((candidate) => candidate.name === name) ?? initializeApp(configuration, name)
  const auth = getAuth(app)
  diagnostics.step("firebase-app-ready")
  const stopPersistence = diagnostics.wait("firebase-persistence-requested")
  try {
    await setPersistence(auth, browserLocalPersistence)
    diagnostics.step("firebase-persistence-ready")
  } finally {
    stopPersistence()
  }
  const stopState = diagnostics.wait("firebase-state-requested")
  try {
    await auth.authStateReady()
    const legacyName = `magi:${scope}`
    const legacyApp = getApps().find((candidate) => candidate.name === legacyName)
    const legacyAuth = legacyApp
      ? getAuth(legacyApp)
      : initializeAuth(initializeApp(configuration, legacyName), { persistence: browserSessionPersistence })
    await legacyAuth.authStateReady()
    if (legacyAuth.currentUser) {
      const stopMigration = diagnostics.wait("firebase-session-migration-requested")
      try {
        if (!auth.currentUser) await updateCurrentUser(auth, legacyAuth.currentUser)
        // Clear even a superseded legacy user so sign-out cannot resurrect it after reload.
        await signOut(legacyAuth)
        diagnostics.step("firebase-session-migrated")
      } finally {
        stopMigration()
      }
    }
  } finally {
    stopState()
  }
  return auth
}

const session = (auth: Auth): FirebaseSession | undefined => {
  if (!auth.currentUser) return undefined
  return {
    getIdToken: () => auth.currentUser!.getIdToken(),
    signOut: () => signOut(auth),
  }
}

export const restoreFirebaseSession = async (configuration: FirebaseOptions, scope: string) => {
  const diagnostics = createAuthDiagnostics("restore")
  try {
    const auth = await configuredAuth(configuration, scope, diagnostics)
    const restored = session(auth)
    diagnostics.step("firebase-session-restored", { hasUser: Boolean(restored) })
    diagnostics.step("attempt-completed")
    return restored
  } catch (reason) {
    diagnostics.failed("attempt-failed", reason)
    throw reason
  } finally {
    diagnostics.close()
  }
}

export const signOutFirebaseSession = async (configuration: FirebaseOptions, scope: string) => {
  const diagnostics = createAuthDiagnostics("sign-out")
  try {
    const auth = await configuredAuth(configuration, scope, diagnostics)
    diagnostics.wait("firebase-sign-out-requested")
    await signOut(auth)
    diagnostics.step("attempt-completed")
  } catch (reason) {
    diagnostics.failed("attempt-failed", reason)
    throw reason
  } finally {
    diagnostics.close()
  }
}

const signInWithGoogle = async (auth: Auth, diagnostics: AuthDiagnostics) => {
  const provider = new GoogleAuthProvider()
  provider.setCustomParameters({ prompt: "select_account" })
  const previousUser = auth.currentUser
  let receivedUser: User | undefined
  let stopWaiting: (() => void) | undefined
  let receive: (user: User) => void = () => undefined
  const updatedUser = new Promise<User>((resolve) => {
    receive = resolve
  })
  const unsubscribe = onIdTokenChanged(auth, (user) => {
    diagnostics.step("firebase-user-event", {
      hasUser: Boolean(user),
      isNewUser: Boolean(user && user !== previousUser),
    })
    if (!user || user === previousUser) return
    receivedUser = user
    receive(user)
  })
  const stopPopup = diagnostics.wait("google-popup-requested")
  try {
    const credential = await signInWithPopup(auth, provider)
    diagnostics.step("google-popup-result")
    return credential.user
  } catch (reason) {
    stopPopup()
    diagnostics.failed("google-popup-failed", reason)
    if (typeof reason !== "object" || !reason || !("code" in reason) || reason.code !== "auth/popup-closed-by-user")
      throw reason
    // Firebase's helper can close before the ID-token exchange completes. Never accept the previous session.
    diagnostics.step("recovery-started", { receivedNewUser: Boolean(receivedUser) })
    const user =
      receivedUser ??
      (await Promise.race([
        updatedUser,
        new Promise<undefined>((resolve) => {
          const timer = setTimeout(resolve, 10_000)
          stopWaiting = () => clearTimeout(timer)
        }),
      ]))
    if (user) {
      diagnostics.step("recovery-result", { receivedNewUser: true })
      return user
    }
    diagnostics.step("recovery-expired", { receivedNewUser: false })
    throw reason
  } finally {
    unsubscribe()
    stopPopup()
    stopWaiting?.()
  }
}

export const authenticateWithFirebase = async (
  configuration: FirebaseOptions,
  scope: string,
  input: FirebaseSignIn,
  trace?: AuthDiagnostics,
) => {
  const diagnostics =
    trace ?? createAuthDiagnostics(input.method === "google" ? "google" : input.create ? "create-account" : "email")
  try {
    const auth = await configuredAuth(configuration, scope, diagnostics)
    const stopSignIn = input.method === "email" ? diagnostics.wait("email-sign-in-requested") : undefined
    const user = await (
      input.method === "google"
        ? signInWithGoogle(auth, diagnostics)
        : input.create
          ? createUserWithEmailAndPassword(auth, input.email, input.password).then((credential) => credential.user)
          : signInWithEmailAndPassword(auth, input.email, input.password).then((credential) => credential.user)
    ).finally(() => stopSignIn?.())
    diagnostics.step("firebase-credential-ready")
    const stopToken = diagnostics.wait("firebase-token-requested")
    try {
      await user.getIdToken()
      diagnostics.step("firebase-token-ready")
    } finally {
      stopToken()
    }
    if (!trace) diagnostics.step("attempt-completed")
    return session(auth)!
  } catch (reason) {
    if (!trace) diagnostics.failed("attempt-failed", reason)
    throw reason
  } finally {
    if (!trace) diagnostics.close()
  }
}

export const authenticateWithFirebaseConnection = async (
  configuration: FirebaseOptions,
  scope: string,
  token: string,
  trace?: AuthDiagnostics,
) => {
  const diagnostics = trace ?? createAuthDiagnostics("connection")
  try {
    const auth = await configuredAuth(configuration, scope, diagnostics)
    const stopSignIn = diagnostics.wait("firebase-custom-token-requested")
    const credential = await signInWithCustomToken(auth, token).finally(stopSignIn)
    diagnostics.step("firebase-credential-ready")
    const stopToken = diagnostics.wait("firebase-token-requested")
    try {
      await credential.user.getIdToken()
      diagnostics.step("firebase-token-ready")
      if (!trace) diagnostics.step("attempt-completed")
      return session(auth)!
    } finally {
      stopToken()
    }
  } catch (reason) {
    if (!trace) diagnostics.failed("attempt-failed", reason)
    throw reason
  } finally {
    if (!trace) diagnostics.close()
  }
}
