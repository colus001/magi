type AuthOperation = "restore" | "google" | "email" | "create-account" | "connection" | "sign-out"

type AuthStage =
  | "attempt-started"
  | "sdk-import-requested"
  | "sdk-import-ready"
  | "firebase-initializing"
  | "firebase-app-ready"
  | "firebase-persistence-requested"
  | "firebase-persistence-ready"
  | "firebase-state-requested"
  | "firebase-session-migration-requested"
  | "firebase-session-migrated"
  | "firebase-ready"
  | "firebase-session-restored"
  | "firebase-user-event"
  | "google-popup-requested"
  | "google-popup-result"
  | "google-popup-failed"
  | "recovery-started"
  | "recovery-result"
  | "recovery-expired"
  | "email-sign-in-requested"
  | "firebase-custom-token-requested"
  | "firebase-credential-ready"
  | "firebase-token-requested"
  | "firebase-token-ready"
  | "firebase-sign-out-requested"
  | "magi-token-requested"
  | "magi-token-ready"
  | "magi-session-requested"
  | "magi-session-created"
  | "magi-account-requested"
  | "magi-account-accepted"
  | "connection-grant-requested"
  | "connection-grant-ready"
  | "connection-result-sending"
  | "connection-result-sent"
  | "connection-result-received"
  | "connection-grant-exchange-requested"
  | "connection-grant-exchanged"
  | "attempt-completed"
  | "attempt-failed"

interface AuthDiagnosticFields {
  readonly hasUser?: boolean
  readonly isNewUser?: boolean
  readonly receivedNewUser?: boolean
  readonly reused?: boolean
  readonly crossOriginAuthDomain?: boolean
  readonly hasOpener?: boolean
  readonly secureContext?: boolean
  readonly crossOriginIsolated?: boolean
  readonly serviceWorkerControlled?: boolean
  readonly cookiesEnabled?: boolean
}

const booleanFields = [
  "hasUser",
  "isNewUser",
  "receivedNewUser",
  "reused",
  "crossOriginAuthDomain",
  "hasOpener",
  "secureContext",
  "crossOriginIsolated",
  "serviceWorkerControlled",
  "cookiesEnabled",
] as const

const errorCodes = new Set([
  "auth/popup-closed-by-user",
  "auth/popup-blocked",
  "auth/cancelled-popup-request",
  "auth/network-request-failed",
  "auth/web-storage-unsupported",
  "auth/unauthorized-domain",
  "auth/invalid-api-key",
  "auth/auth-domain-config-required",
  "auth/operation-not-allowed",
  "auth/operation-not-supported-in-this-environment",
  "auth/internal-error",
  "auth/invalid-auth-event",
  "auth/timeout",
  "auth/invalid-credential",
  "auth/user-token-expired",
  "auth/user-disabled",
  "auth/invalid-custom-token",
  "auth/custom-token-mismatch",
  "auth/account-exists-with-different-credential",
  "auth/email-already-in-use",
  "auth/weak-password",
  "auth/too-many-requests",
  "auth/invalid-email",
  "auth_session_invalid",
  "auth_invalid_credentials",
  "auth_invalid_request",
  "auth_csrf_invalid",
  "forbidden_origin",
  "server_closing",
  "internal_error",
])

let nextAttempt = 0

export const createAuthDiagnostics = (operation: AuthOperation) => {
  const prefix = `[Magi auth #${++nextAttempt}]`
  const startedAt = performance.now()
  const pending = new Set<() => void>()
  let lastStage: AuthStage = "attempt-started"
  let closed = false
  const write = (
    stage: AuthStage | "waiting",
    fields: AuthDiagnosticFields = {},
    failure?: { readonly code: string; readonly status?: number; readonly failedAfter: AuthStage },
    waitingFor?: AuthStage,
  ) => {
    if (closed) return
    try {
      // Construct an allowlisted record; never pass SDK objects, messages, URLs, or credentials to the console.
      const safeFields = Object.fromEntries(
        booleanFields.flatMap((key) => (typeof fields[key] === "boolean" ? [[key, fields[key]]] : [])),
      )
      const detail = {
        operation,
        elapsedMs: Math.round(performance.now() - startedAt),
        ...safeFields,
        ...failure,
        ...(waitingFor ? { waitingFor } : {}),
      }
      if (failure || waitingFor) console.warn(prefix, stage, detail)
      else console.info(prefix, stage, detail)
    } catch {
      // Diagnostics must not change authentication if a console observer fails.
    }
  }
  const trace = {
    step: (stage: AuthStage, fields?: AuthDiagnosticFields) => {
      write(stage, fields)
      lastStage = stage
    },
    failed: (stage: AuthStage, reason: unknown) => {
      let code = "unknown"
      let status: number | undefined
      try {
        if (typeof reason === "object" && reason) {
          if ("code" in reason && typeof reason.code === "string" && errorCodes.has(reason.code)) code = reason.code
          if (
            "status" in reason &&
            typeof reason.status === "number" &&
            Number.isInteger(reason.status) &&
            reason.status >= 100 &&
            reason.status <= 599
          )
            status = reason.status
        }
      } catch {
        // Even an unreadable error object must leave the original failure intact.
      }
      write(stage, {}, { code, ...(status === undefined ? {} : { status }), failedAfter: lastStage })
    },
    wait: (stage: AuthStage, fields?: AuthDiagnosticFields) => {
      trace.step(stage, fields)
      if (closed) return () => undefined
      const timers = [10_000, 30_000, 60_000].map((delay) =>
        setTimeout(() => write("waiting", fields, undefined, stage), delay),
      )
      const stop = () => {
        timers.forEach((timer) => clearTimeout(timer))
        pending.delete(stop)
      }
      pending.add(stop)
      return stop
    },
    close: () => {
      closed = true
      pending.forEach((stop) => stop())
    },
  }
  try {
    trace.step(
      "attempt-started",
      typeof window === "undefined"
        ? {}
        : {
            hasOpener: Boolean(window.opener),
            secureContext: window.isSecureContext,
            crossOriginIsolated: window.crossOriginIsolated,
            serviceWorkerControlled: "serviceWorker" in navigator && Boolean(navigator.serviceWorker.controller),
            cookiesEnabled: navigator.cookieEnabled,
          },
    )
  } catch {
    trace.step("attempt-started")
  }
  return trace
}

export type AuthDiagnostics = ReturnType<typeof createAuthDiagnostics>
