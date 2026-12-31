import { Cloud, KeyRound, LogOut } from "lucide-react"
import { useEffect, useRef, useState, type FormEvent, type ReactNode } from "react"
import { Button } from "@/components/ui/button"
import type {
  AuthenticationConfiguration,
  CloudOAuthAuthorization,
  CloudOAuthAuthorizationRequest,
  ServerIdentity,
} from "@magi/chat/contracts"
import { mobileOAuthClientId, mobileOAuthRedirectUri } from "@magi/chat/contracts"
import { ApiProvider } from "./api-context"
import { BrandLockup } from "./brand"
import { ApiError, createApiClient, type Account, type ApiClient } from "./api"
import { App, ServerSwitcher } from "./app"
import type { FirebaseSession } from "./firebase-client"
import { createAuthDiagnostics, type AuthDiagnostics } from "./auth-diagnostics"
import { loadServerSelection, normalizeServerOrigin, persistServerSelection, upsertServer } from "./server-selection"
import { useI18n } from "@magi/i18n/react"
import { previousCloudOrigin, publicCloudOrigin } from "@magi/client/server-presets"

type AuthState =
  | { readonly status: "loading" }
  | { readonly status: "error"; readonly message: string }
  | {
      readonly status: "local"
      readonly configuration: Extract<AuthenticationConfiguration, { readonly mode: "local" }>
      readonly client: ApiClient
    }
  | {
      readonly status: "cloud"
      readonly configuration: Extract<AuthenticationConfiguration, { readonly mode: "cloud" }>
      readonly client: ApiClient
      readonly broker?: ApiClient
      readonly session?: FirebaseSession
      readonly account?: Account
    }

interface CloudConnectionRequest {
  readonly returnOrigin: string
  readonly state: string
}

const CLOUD_CONNECTION_MESSAGE = "magi-cloud-connection"

const initialSelection = () => loadServerSelection(window.location.origin)

export function AuthenticatedApp() {
  const { t } = useI18n()
  const oauth = readCloudOAuthRequest()
  if (oauth === null) return <AuthShell status={t("This cloud authorization request is invalid.")} />
  if (oauth) return <CloudOAuthAuthorizationApp request={oauth} />
  const connection = readCloudConnectionRequest()
  if (connection === null) return <AuthShell status={t("This cloud connection request is invalid.")} />
  if (connection) return <CloudConnectionApp request={connection} />
  return <SelectedServerApp />
}

function SelectedServerApp() {
  const { t } = useI18n()
  const [selection, setSelection] = useState(initialSelection)
  const [state, setState] = useState<AuthState>({ status: "loading" })
  const [retryVersion, setRetryVersion] = useState(0)
  const sessionsRef = useRef(new Map<string, FirebaseSession>())
  const selectionRequestRef = useRef(0)
  const selectedOriginRef = useRef(selection.selectedOrigin)
  const homeClientRef = useRef<ApiClient | undefined>(undefined)
  const homeModeRef = useRef<AuthenticationConfiguration["mode"] | undefined>(undefined)
  const desktopWebfetchRef = useRef(false)
  if (!homeClientRef.current) homeClientRef.current = createApiClient({ origin: window.location.origin })
  selectedOriginRef.current = selection.selectedOrigin

  const selectedClient = (origin: string, getAccessToken?: () => Promise<string | undefined>) => {
    const client = createApiClient({
      origin,
      getAccessToken,
      onUnauthorized: () =>
        setState((current) =>
          current.status === "cloud" && current.client === client ? { ...current, account: undefined } : current,
        ),
    })
    return client
  }

  useEffect(() => {
    let cancelled = false
    const origin = selection.selectedOrigin
    const publicClient = selectedClient(origin)
    setState({ status: "loading" })
    void publicClient
      .getAuthenticationConfiguration()
      .then(async (configuration) => {
        if (cancelled) return
        const server = { ...configuration.server, origin }
        const nextConfiguration = { ...configuration, server }
        if (!cancelled)
          setSelection((current) => {
            const servers = upsertServer(current.servers, server)
            persistServerSelection(servers, origin)
            return { ...current, servers }
          })
        if (origin === window.location.origin) {
          homeModeRef.current = nextConfiguration.mode
          desktopWebfetchRef.current = nextConfiguration.mode === "local" && nextConfiguration.desktopWebfetch === true
        }
        if (nextConfiguration.mode === "local")
          return { status: "local" as const, configuration: nextConfiguration, client: publicClient }

        const homeConfiguration =
          origin === window.location.origin
            ? nextConfiguration
            : await homeClientRef.current!.getAuthenticationConfiguration()
        homeModeRef.current = homeConfiguration.mode
        desktopWebfetchRef.current = homeConfiguration.mode === "local" && homeConfiguration.desktopWebfetch === true
        if (homeConfiguration.mode === "local" && origin !== window.location.origin) {
          const broker = homeClientRef.current!
          const brokerStatus = await broker.getCloudOAuthStatus(origin)
          if (brokerStatus.status === "connected") {
            const client = selectedClient(origin, () => broker.getCloudOAuthAccessToken(origin))
            let account: Account | null
            try {
              account = await client.getAccount()
            } catch (reason) {
              if (!(reason instanceof ApiError) || reason.status !== 401) throw reason
              await broker.removeCloudOAuth(origin).catch(() => undefined)
              account = null
            }
            return {
              status: "cloud" as const,
              configuration: nextConfiguration,
              client,
              broker,
              ...(account ? { account } : {}),
            }
          }
          return {
            status: "cloud" as const,
            configuration: nextConfiguration,
            client: publicClient,
            broker,
          }
        }

        const { restoreFirebaseSession } = await import("./firebase-client")
        const session =
          sessionsRef.current.get(origin) ?? (await restoreFirebaseSession(nextConfiguration.firebase, origin))
        if (cancelled) return
        if (session) {
          sessionsRef.current.set(origin, session)
          const client = selectedClient(origin, session.getIdToken)
          let account: Account | null
          try {
            account = await client.getAccount()
          } catch (reason) {
            if (!(reason instanceof ApiError) || reason.status !== 401) throw reason
            account = null
          }
          return {
            status: "cloud" as const,
            configuration: nextConfiguration,
            client,
            session,
            ...(account ? { account } : {}),
          }
        }

        const cookieAccount = await loadSameOriginAccount(publicClient, origin, window.location.origin)
        return {
          status: "cloud" as const,
          configuration: nextConfiguration,
          client: publicClient,
          ...(cookieAccount ? { account: cookieAccount } : {}),
        }
      })
      .then((next) => !cancelled && next && setState(next))
      .catch((error: unknown) => !cancelled && setState({ status: "error", message: errorMessage(error) }))
    return () => {
      cancelled = true
    }
  }, [retryVersion, selection.selectedOrigin])

  useEffect(() => {
    if (!desktopWebfetchRef.current) return
    const controller = new AbortController()
    const origin = state.status === "cloud" && state.broker && state.account ? state.configuration.server.origin : null
    void homeClientRef.current!.selectDesktopWebfetchCloud(origin, controller.signal).catch(() => undefined)
    return () => controller.abort()
  }, [state])

  const selectServer = async (value: string) => {
    const request = ++selectionRequestRef.current
    const origin = normalizeServerOrigin(value)
    const configuration = await createApiClient({ origin }).getAuthenticationConfiguration()
    if (selectionRequestRef.current !== request) return
    const server = { ...configuration.server, origin }
    setSelection((current) => {
      const servers = upsertServer(current.servers, server)
      persistServerSelection(servers, origin)
      return { servers, selectedOrigin: origin }
    })
    if (origin !== selection.selectedOrigin) {
      window.history.replaceState(null, "", "/")
      setState({ status: "loading" })
    }
  }

  const removeServer = async (origin: string) => {
    if (origin === window.location.origin) return
    if (homeModeRef.current === "local") {
      try {
        await homeClientRef.current?.removeCloudOAuth(origin)
      } catch (reason) {
        setState({ status: "error", message: errorMessage(reason) })
        return
      }
    }
    selectionRequestRef.current++
    setSelection((current) => {
      const servers = current.servers.filter((server) => server.origin !== origin)
      const selectedOrigin = current.selectedOrigin === origin ? window.location.origin : current.selectedOrigin
      persistServerSelection(servers, selectedOrigin)
      return { servers, selectedOrigin }
    })
  }

  const selectedServer =
    selection.servers.find(({ origin }) => origin === selection.selectedOrigin) ??
    ({ name: "Magi server", origin: selection.selectedOrigin, mode: "local" } satisfies ServerIdentity)
  const switcher = (
    <ServerSwitcher
      server={selectedServer}
      servers={selection.servers}
      homeOrigin={window.location.origin}
      onSelect={selectServer}
      onRemove={removeServer}
    />
  )

  if (state.status === "loading")
    return <AuthShell status={`Connecting to ${selectedServer.name}...`} action={switcher} />
  if (state.status === "error")
    return (
      <AuthShell
        status={state.message}
        action={
          <>
            {selection.selectedOrigin === previousCloudOrigin && (
              <p className="auth-move">
                {t("Magi Cloud has moved. Sign in again at {{origin}}.", { origin: publicCloudOrigin })}
              </p>
            )}
            <div className="auth-actions">
              <Button onClick={() => setRetryVersion((current) => current + 1)}>Retry</Button>
              {sessionsRef.current.get(selection.selectedOrigin) ? (
                <Button
                  variant="outline"
                  onClick={async () => {
                    const session = sessionsRef.current.get(selection.selectedOrigin)
                    if (!session) return
                    try {
                      await signOutCloudAccount(selection.selectedOrigin, window.location.origin, session.signOut)
                      sessionsRef.current.delete(selection.selectedOrigin)
                      setRetryVersion((current) => current + 1)
                    } catch (reason) {
                      setState({ status: "error", message: errorMessage(reason) })
                    }
                  }}
                >
                  Sign out
                </Button>
              ) : null}
              {switcher}
            </div>
          </>
        }
      />
    )
  if (state.status === "local")
    return (
      <ApiProvider client={state.client}>
        <App
          key={state.configuration.server.origin}
          server={state.configuration.server}
          servers={selection.servers}
          homeOrigin={window.location.origin}
          onSelectServer={selectServer}
          onRemoveServer={removeServer}
        />
      </ApiProvider>
    )
  if (!state.account)
    return (
      <ApiProvider client={state.client}>
        <App
          key={state.configuration.server.origin}
          connectionPrompt={
            state.broker ? (
              <CloudOAuthConnectionPrompt
                broker={state.broker}
                server={state.configuration.server}
                onAuthenticated={async () => {
                  const origin = state.configuration.server.origin
                  const broker = state.broker!
                  const client = selectedClient(origin, () => broker.getCloudOAuthAccessToken(origin))
                  const account = await client.getAccount()
                  if (!account) throw new Error("The selected server did not accept this account")
                  if (selectedOriginRef.current !== origin) return
                  setState({ ...state, client, account })
                }}
              />
            ) : (
              <CloudConnectionPrompt
                configuration={state.configuration.firebase}
                server={state.configuration.server}
                applicationOrigin={window.location.origin}
                onAuthenticated={async (session) => {
                  const origin = state.configuration.server.origin
                  sessionsRef.current.set(origin, session)
                  if (selectedOriginRef.current !== origin) {
                    setRetryVersion((current) => current + 1)
                    return
                  }
                  const client = selectedClient(origin, session.getIdToken)
                  const account = await client.getAccount()
                  if (!account) throw new Error("The selected server did not accept this account")
                  if (selectedOriginRef.current !== origin) {
                    setRetryVersion((current) => current + 1)
                    return
                  }
                  setState({ ...state, client, session, account })
                }}
              />
            )
          }
          server={state.configuration.server}
          servers={selection.servers}
          homeOrigin={window.location.origin}
          onSelectServer={selectServer}
          onRemoveServer={removeServer}
        />
      </ApiProvider>
    )
  return (
    <ApiProvider client={state.client}>
      <App
        key={`${state.configuration.server.origin}:${state.account.uid}`}
        account={state.account}
        server={state.configuration.server}
        servers={selection.servers}
        homeOrigin={window.location.origin}
        onSelectServer={selectServer}
        onRemoveServer={removeServer}
        onSignOut={async () => {
          try {
            if (state.broker) await state.broker.removeCloudOAuth(state.configuration.server.origin)
            else {
              const { signOutFirebaseSession } = await import("./firebase-client")
              await signOutCloudAccount(state.configuration.server.origin, window.location.origin, () =>
                signOutFirebaseSession(state.configuration.firebase, state.configuration.server.origin),
              )
            }
          } catch (reason) {
            setState({ status: "error", message: errorMessage(reason) })
            return
          }
          sessionsRef.current.delete(state.configuration.server.origin)
          const client = selectedClient(state.configuration.server.origin)
          setState({
            status: "cloud",
            configuration: state.configuration,
            client,
            ...(state.broker ? { broker: state.broker } : {}),
          })
        }}
      />
    </ApiProvider>
  )
}

function CloudOAuthConnectionPrompt({
  broker,
  server,
  onAuthenticated,
}: {
  readonly broker: ApiClient
  readonly server: ServerIdentity
  readonly onAuthenticated: () => Promise<void>
}) {
  const [authorization, setAuthorization] = useState<CloudOAuthAuthorization>()
  const { t, locale } = useI18n()
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string>()

  useEffect(() => {
    if (!authorization) return
    let cancelled = false
    let completed = false
    let timer: number | undefined
    const poll = async () => {
      try {
        const status = await broker.getCloudOAuthStatus(server.origin)
        if (cancelled) return
        if (status.status === "connected") {
          completed = true
          await onAuthenticated()
          return
        }
        if (status.status === "error" || status.status === "cancelled" || status.status === "disconnected") {
          setBusy(false)
          setAuthorization(undefined)
          setError(status.status === "error" ? status.error : "Cloud authorization did not complete.")
          return
        }
        timer = window.setTimeout(() => void poll(), 500)
      } catch (reason) {
        if (!cancelled) {
          setBusy(false)
          setError(errorMessage(reason))
        }
      }
    }
    timer = window.setTimeout(() => void poll(), 500)
    return () => {
      cancelled = true
      if (timer !== undefined) window.clearTimeout(timer)
      if (!completed) void broker.cancelCloudOAuth(authorization.id).catch(() => undefined)
    }
  }, [authorization, broker, onAuthenticated, server.origin])

  const start = async () => {
    const launch = prepareCloudOAuthWindow()
    setBusy(true)
    setError(undefined)
    try {
      const status = await broker.getCloudOAuthStatus(server.origin)
      if (status.status === "pending") await broker.cancelCloudOAuth(status.id)
      const nextAuthorization = await broker.startCloudOAuth(server.origin)
      const url = new URL(nextAuthorization.url)
      url.searchParams.set("ui_locales", locale)
      launch.open(url.href)
      setAuthorization({ ...nextAuthorization, url: url.href })
    } catch (reason) {
      launch.close()
      setBusy(false)
      setError(errorMessage(reason))
    }
  }

  return (
    <div className="cloud-connection-prompt">
      <span className="empty-mark" aria-hidden="true">
        <Cloud />
      </span>
      <p className="empty-kicker">{t("Cloud connection")}</p>
      <h2>{t("Sign in at {{server}}", { server: server.name })}</h2>
      <p>{t("Your system browser will return securely to this Magi app after sign-in.")}</p>
      {authorization ? (
        <Button asChild variant="outline">
          <a href={authorization.url} target="_blank" rel="noreferrer">
            <Cloud aria-hidden="true" /> {t("Sign-in did not open? Try again")}
          </a>
        </Button>
      ) : (
        <Button disabled={busy} onClick={() => void start()}>
          <Cloud aria-hidden="true" /> {t(busy ? "Preparing sign-in..." : "Connect cloud account")}
        </Button>
      )}
      {authorization ? <p className="empty-kicker">{t("Waiting for authorization in your browser...")}</p> : null}
      {error ? (
        <p className="auth-form-error" role="alert">
          {error}
        </p>
      ) : null}
    </div>
  )
}

export const prepareCloudOAuthWindow = (openWindow = window.open.bind(window)) => {
  const prepared = openWindow("about:blank", "_blank")
  if (prepared) prepared.opener = null
  return {
    open: (url: string) => {
      if (prepared && !prepared.closed) {
        prepared.location.replace(url)
        return
      }
      openWindow(url, "_blank", "noopener,noreferrer")
    },
    close: () => {
      if (prepared && !prepared.closed) prepared.close()
    },
  }
}

function CloudConnectionPrompt({
  configuration,
  server,
  applicationOrigin,
  onAuthenticated,
}: {
  readonly configuration: Extract<AuthenticationConfiguration, { readonly mode: "cloud" }>["firebase"]
  readonly server: ServerIdentity
  readonly applicationOrigin: string
  readonly onAuthenticated: (session: FirebaseSession) => Promise<void>
}) {
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string>()
  const cleanupRef = useRef<() => void>(() => undefined)
  const { t, locale } = useI18n()
  useEffect(() => () => cleanupRef.current(), [])

  const connect = () => {
    cleanupRef.current()
    setError(undefined)
    const state = randomConnectionState()
    const url = new URL("/", server.origin)
    url.searchParams.set("magi-connect", "1")
    url.searchParams.set("ui_locales", locale)
    url.searchParams.set("returnOrigin", applicationOrigin)
    url.searchParams.set("state", state)
    const popup = window.open(url, "_blank", "popup,width=560,height=760")
    if (!popup) {
      setError("Allow pop-ups to sign in at the selected cloud server.")
      return
    }

    setBusy(true)
    const cleanup = () => {
      window.removeEventListener("message", receive)
      window.clearInterval(closed)
      if (!popup.closed) popup.close()
      cleanupRef.current = () => undefined
    }
    const receive = (event: MessageEvent<unknown>) => {
      if (event.origin !== server.origin || event.source !== popup || !isConnectionMessage(event.data, state)) return
      const message = event.data
      cleanup()
      void (async () => {
        const diagnostics = createAuthDiagnostics("connection")
        diagnostics.step("connection-result-received")
        try {
          const { authenticateWithFirebaseConnection } = await import("./firebase-client")
          const client = createApiClient({ origin: server.origin })
          const stopExchange = diagnostics.wait("connection-grant-exchange-requested")
          let token: string
          try {
            token = await client.exchangeCloudConnection(message.grant)
            diagnostics.step("connection-grant-exchanged")
          } finally {
            stopExchange()
          }
          const session = await authenticateWithFirebaseConnection(configuration, server.origin, token, diagnostics)
          diagnostics.wait("magi-account-requested")
          await onAuthenticated(session)
          diagnostics.step("attempt-completed")
        } catch (reason) {
          diagnostics.failed("attempt-failed", reason)
          setError(firebaseError(reason))
        } finally {
          diagnostics.close()
          setBusy(false)
        }
      })()
    }
    const closed = window.setInterval(() => {
      if (!popup.closed) return
      cleanup()
      setBusy(false)
    }, 250)
    cleanupRef.current = cleanup
    window.addEventListener("message", receive)
  }

  return (
    <div className="cloud-connection-prompt">
      <span className="empty-mark" aria-hidden="true">
        <Cloud />
      </span>
      <p className="empty-kicker">{t("Cloud connection")}</p>
      <h2>{t("Sign in at {{server}}", { server: server.name })}</h2>
      <p>{t("{{server}} requires an account before this app can connect.", { server: server.name })}</p>
      <Button disabled={busy} onClick={connect}>
        <Cloud aria-hidden="true" />
        {t(busy ? "Waiting for {{server}}..." : "Open {{server}} sign-in", { server: server.name })}
      </Button>
      {error ? (
        <p className="auth-form-error" role="alert">
          {error}
        </p>
      ) : null}
    </div>
  )
}

function CloudOAuthAuthorizationApp({ request }: { readonly request: CloudOAuthAuthorizationRequest }) {
  const { t } = useI18n()
  const [state, setState] = useState<
    | { readonly status: "loading" }
    | { readonly status: "error"; readonly message: string }
    | {
        readonly status: "authentication"
        readonly configuration: Extract<AuthenticationConfiguration, { readonly mode: "cloud" }>
      }
    | {
        readonly status: "authorization"
        readonly configuration: Extract<AuthenticationConfiguration, { readonly mode: "cloud" }>
        readonly client: ApiClient
        readonly account: Account
      }
  >({ status: "loading" })
  const [busy, setBusy] = useState(false)

  useEffect(() => {
    let cancelled = false
    void (async () => {
      const publicClient = createApiClient({ origin: window.location.origin })
      const discovered = await publicClient.getAuthenticationConfiguration()
      if (discovered.mode !== "cloud") throw new Error("This Magi server does not support cloud authorization.")
      const configuration = { ...discovered, server: { ...discovered.server, origin: window.location.origin } }
      const { restoreFirebaseSession } = await import("./firebase-client")
      const session = await restoreFirebaseSession(configuration.firebase, window.location.origin)
      if (session) {
        const client = createApiClient({ origin: window.location.origin, getAccessToken: session.getIdToken })
        try {
          const account = await client.getAccount()
          if (account) {
            if (!cancelled) setState({ status: "authorization", configuration, client, account })
            return
          }
        } catch (reason) {
          if (!(reason instanceof ApiError) || reason.status !== 401) throw reason
        }
      }
      const account = await loadSameOriginAccount(publicClient, window.location.origin, window.location.origin)
      if (account) {
        if (!cancelled) setState({ status: "authorization", configuration, client: publicClient, account })
        return
      }
      if (!cancelled) setState({ status: "authentication", configuration })
    })().catch((reason: unknown) => !cancelled && setState({ status: "error", message: errorMessage(reason) }))
    return () => {
      cancelled = true
    }
  }, [])

  if (state.status === "loading") return <AuthShell status={t("Checking your cloud session...")} />
  if (state.status === "error") return <AuthShell status={state.message} />
  if (state.status === "authentication")
    return (
      <FirebaseSignInForm
        configuration={state.configuration.firebase}
        server={state.configuration.server}
        applicationOrigin={window.location.origin}
        onAuthenticated={async (session, diagnostics) => {
          const publicClient = createApiClient({ origin: window.location.origin })
          await exchangeCloudSession(publicClient, session, diagnostics)
          const client = createApiClient({ origin: window.location.origin, getAccessToken: session.getIdToken })
          const stopAccount = diagnostics.wait("magi-account-requested")
          const account = await client.getAccount()
          stopAccount()
          if (!account) throw new Error("This cloud did not accept the authenticated account.")
          diagnostics.step("magi-account-accepted")
          setState({ status: "authorization", configuration: state.configuration, client, account })
        }}
      />
    )

  return (
    <AuthShell
      status={t("Continue to {{server}} as {{account}}?", {
        server: state.configuration.server.name,
        account: state.account.displayName ?? state.account.email ?? state.account.uid,
      })}
      action={
        <div className="auth-actions">
          <Button
            disabled={busy}
            onClick={async () => {
              setBusy(true)
              try {
                const redirect = new URL(await state.client.authorizeCloudOAuth(request))
                if (!isExpectedOAuthCallback(redirect, request))
                  throw new Error("The cloud returned an invalid callback.")
                window.location.assign(redirect.href)
              } catch (reason) {
                setState({ status: "error", message: errorMessage(reason) })
              } finally {
                setBusy(false)
              }
            }}
          >
            {t(busy ? "Authorizing..." : "Continue")}
          </Button>
          <Button
            variant="outline"
            disabled={busy}
            onClick={async () => {
              setBusy(true)
              try {
                const { signOutFirebaseSession } = await import("./firebase-client")
                await signOutCloudAccount(window.location.origin, window.location.origin, () =>
                  signOutFirebaseSession(state.configuration.firebase, window.location.origin),
                )
                setState({ status: "authentication", configuration: state.configuration })
              } catch (reason) {
                setState({ status: "error", message: errorMessage(reason) })
              } finally {
                setBusy(false)
              }
            }}
          >
            <LogOut aria-hidden="true" /> {t("Sign out")}
          </Button>
        </div>
      }
    />
  )
}

function CloudConnectionApp({ request }: { readonly request: CloudConnectionRequest }) {
  const { t } = useI18n()
  const [state, setState] = useState<
    | { readonly status: "loading" }
    | { readonly status: "error"; readonly message: string }
    | {
        readonly status: "authentication"
        readonly configuration: Extract<AuthenticationConfiguration, { readonly mode: "cloud" }>
      }
    | { readonly status: "complete" }
  >({ status: "loading" })

  useEffect(() => {
    let cancelled = false
    void (async () => {
      if (!window.opener || referrerOrigin() !== request.returnOrigin)
        throw new Error("Return to the app and start the cloud connection again.")
      const publicClient = createApiClient({ origin: window.location.origin })
      const discovered = await publicClient.getAuthenticationConfiguration()
      if (discovered.mode !== "cloud") throw new Error("This Magi server does not support cloud sign-in.")
      const configuration = { ...discovered, server: { ...discovered.server, origin: window.location.origin } }
      const { restoreFirebaseSession } = await import("./firebase-client")
      const session = await restoreFirebaseSession(configuration.firebase, window.location.origin)
      if (session) {
        const client = createApiClient({ origin: window.location.origin, getAccessToken: session.getIdToken })
        try {
          if (await client.getAccount()) {
            await sendCloudConnection(client, request)
            if (!cancelled) setState({ status: "complete" })
            return
          }
        } catch (reason) {
          if (!(reason instanceof ApiError) || reason.status !== 401) throw reason
        }
      }

      const cookieAccount = await loadSameOriginAccount(publicClient, window.location.origin, window.location.origin)
      if (cookieAccount) {
        await sendCloudConnection(publicClient, request)
        if (!cancelled) setState({ status: "complete" })
        return
      }
      if (!cancelled) setState({ status: "authentication", configuration })
    })().catch((reason: unknown) => !cancelled && setState({ status: "error", message: errorMessage(reason) }))
    return () => {
      cancelled = true
    }
  }, [request.returnOrigin, request.state])

  if (state.status === "loading") return <AuthShell status={t("Checking your cloud session...")} />
  if (state.status === "error") return <AuthShell status={state.message} />
  if (state.status === "complete") return <AuthShell status={t("Connected. You can return to the app.")} />
  return (
    <FirebaseSignInForm
      configuration={state.configuration.firebase}
      server={state.configuration.server}
      applicationOrigin={window.location.origin}
      onAuthenticated={async (session, diagnostics) => {
        const publicClient = createApiClient({ origin: window.location.origin })
        await exchangeCloudSession(publicClient, session, diagnostics)
        const client = createApiClient({ origin: window.location.origin, getAccessToken: session.getIdToken })
        await sendCloudConnection(client, request, diagnostics)
        setState({ status: "complete" })
      }}
    />
  )
}

function FirebaseSignInForm({
  configuration,
  server,
  applicationOrigin,
  onAuthenticated,
}: {
  readonly configuration: Extract<AuthenticationConfiguration, { readonly mode: "cloud" }>["firebase"]
  readonly server: ServerIdentity
  readonly applicationOrigin: string
  readonly onAuthenticated: (session: FirebaseSession, diagnostics: AuthDiagnostics) => Promise<void>
}) {
  const [mode, setMode] = useState<"signin" | "create">("signin")
  const { t } = useI18n()
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string>()
  const titleRef = useRef<HTMLHeadingElement>(null)
  const [notice, setNotice] = useState<string>()
  useEffect(() => {
    titleRef.current?.focus()
  }, [])

  const authenticate = async (input: import("./firebase-client").FirebaseSignIn) => {
    const diagnostics = createAuthDiagnostics(
      input.method === "google" ? "google" : input.create ? "create-account" : "email",
    )
    setBusy(true)
    setError(undefined)
    setNotice(undefined)
    try {
      const stopImport = diagnostics.wait("sdk-import-requested")
      const { authenticateWithFirebase } = await import("./firebase-client")
      stopImport()
      diagnostics.step("sdk-import-ready")
      const session = await authenticateWithFirebase(configuration, applicationOrigin, input, diagnostics)
      await onAuthenticated(session, diagnostics)
      diagnostics.step("attempt-completed")
    } catch (reason) {
      diagnostics.failed("attempt-failed", reason)
      setError(firebaseError(reason))
    } finally {
      diagnostics.close()
      setBusy(false)
    }
  }
  const resetSession = async () => {
    setBusy(true)
    setError(undefined)
    setNotice(undefined)
    try {
      const { signOutFirebaseSession } = await import("./firebase-client")
      await signOutCloudAccount(applicationOrigin, window.location.origin, () =>
        signOutFirebaseSession(configuration, applicationOrigin),
      )
      setNotice("Signed out of Magi. You can sign in again or choose another Google account.")
    } catch (reason) {
      setError(firebaseError(reason))
    } finally {
      setBusy(false)
    }
  }
  const submit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    const data = new FormData(event.currentTarget)
    const email = String(data.get("email") ?? "").trim()
    const password = String(data.get("password") ?? "")
    if (!email || !password) return
    void authenticate({ method: "email", email, password, create: mode === "create" })
  }

  return (
    <main className="auth-page">
      <div className="auth-atmosphere" aria-hidden="true" />
      <section className="auth-card" aria-labelledby="auth-title">
        <div className="auth-wordmark">
          <BrandLockup />
        </div>
        <div className="auth-intro">
          <span className="auth-kicker">
            <Cloud aria-hidden="true" /> {server.name}
          </span>
          <h1 ref={titleRef} id="auth-title" tabIndex={-1}>
            {t("Pick up the thread.")}
          </h1>
          <p>{t("Your conversations and encrypted provider connections are waiting in your private Magi account.")}</p>
        </div>
        <Button
          className="google-signin"
          variant="outline"
          disabled={busy}
          onClick={() => void authenticate({ method: "google" })}
        >
          {t("Continue with Google")}
        </Button>
        <div className="auth-divider">
          <span>{t("or use email")}</span>
        </div>
        <form className="email-auth" onSubmit={submit}>
          <label>
            {t("Email")}
            <input name="email" type="email" autoComplete="email" required />
          </label>
          <label>
            {t("Password")}
            <input
              name="password"
              type="password"
              autoComplete={mode === "signin" ? "current-password" : "new-password"}
              minLength={6}
              required
            />
          </label>
          <Button type="submit" disabled={busy}>
            <KeyRound aria-hidden="true" />
            {t(busy ? "Connecting..." : mode === "signin" ? "Sign in" : "Create account")}
          </Button>
        </form>
        {error && (
          <p className="auth-form-error" role="alert">
            {error}
          </p>
        )}
        {notice ? (
          <p className="auth-session-notice" role="status">
            {notice}
          </p>
        ) : null}
        <Button className="auth-signout" variant="ghost" disabled={busy} onClick={() => void resetSession()}>
          <LogOut aria-hidden="true" /> {t("Sign out")}
        </Button>
        <button
          className="auth-mode"
          type="button"
          disabled={busy}
          onClick={() => {
            setMode((current) => (current === "signin" ? "create" : "signin"))
            setError(undefined)
          }}
        >
          {t(mode === "signin" ? "New to this Magi? Create an account" : "Already have an account? Sign in")}
        </button>
      </section>
      <p className="auth-footnote">{t("Provider keys are encrypted before they reach persistent storage.")}</p>
    </main>
  )
}

function AuthShell({ status, action }: { readonly status: string; readonly action?: ReactNode }) {
  return (
    <main className="auth-page">
      <section className="auth-card auth-status" aria-live="polite">
        <div className="auth-wordmark">
          <BrandLockup />
        </div>
        <h1>{status}</h1>
        {action}
      </section>
    </main>
  )
}

const exchangeCloudSession = async (client: ApiClient, session: FirebaseSession, diagnostics: AuthDiagnostics) => {
  const stopToken = diagnostics.wait("magi-token-requested")
  let token: string
  try {
    token = await session.getIdToken()
    diagnostics.step("magi-token-ready")
  } finally {
    stopToken()
  }
  const stopSession = diagnostics.wait("magi-session-requested")
  try {
    await client.exchangeFirebaseSession(token)
    diagnostics.step("magi-session-created")
  } finally {
    stopSession()
  }
}

const sendCloudConnection = async (
  client: ApiClient,
  request: CloudConnectionRequest,
  diagnostics?: AuthDiagnostics,
) => {
  diagnostics?.step("connection-result-sending", { hasOpener: Boolean(window.opener) })
  if (!window.opener) throw new Error("Return to the app and start the cloud connection again.")
  const stopGrant = diagnostics?.wait("connection-grant-requested")
  let grant: string
  try {
    grant = await client.createCloudConnection(request.returnOrigin)
    diagnostics?.step("connection-grant-ready")
  } finally {
    stopGrant?.()
  }
  window.opener.postMessage({ type: CLOUD_CONNECTION_MESSAGE, state: request.state, grant }, request.returnOrigin)
  diagnostics?.step("connection-result-sent")
}

const readCloudOAuthRequest = () => parseCloudOAuthRequest(window.location.search)

export const parseCloudOAuthRequest = (search: string): CloudOAuthAuthorizationRequest | null | undefined => {
  const parameters = new URLSearchParams(search)
  if (!parameters.has("magi-oauth")) return undefined
  try {
    const request = {
      responseType: parameters.get("response_type"),
      clientId: parameters.get("client_id"),
      redirectUri: parameters.get("redirect_uri") ?? "",
      codeChallenge: parameters.get("code_challenge"),
      codeChallengeMethod: parameters.get("code_challenge_method"),
      state: parameters.get("state"),
    }
    const redirect = new URL(request.redirectUri)
    const loopback =
      redirect.protocol === "http:" &&
      ["127.0.0.1", "localhost", "[::1]"].includes(redirect.hostname) &&
      Boolean(redirect.port) &&
      redirect.pathname === "/api/auth/cloud/oauth/callback"
    const browser = redirect.protocol === "https:" && redirect.pathname === "/oauth/callback"
    if (
      parameters.get("magi-oauth") !== "1" ||
      request.responseType !== "code" ||
      (request.clientId !== "magi" && request.clientId !== mobileOAuthClientId) ||
      request.codeChallengeMethod !== "S256" ||
      !request.codeChallenge ||
      !/^[A-Za-z0-9_-]{43}$/.test(request.codeChallenge) ||
      !request.state ||
      !/^[A-Za-z0-9_-]{20,128}$/.test(request.state) ||
      redirect.username ||
      redirect.password ||
      redirect.search ||
      redirect.hash ||
      (request.clientId === mobileOAuthClientId
        ? request.redirectUri !== mobileOAuthRedirectUri
        : !loopback && !browser)
    )
      throw new Error()
    return request as CloudOAuthAuthorizationRequest
  } catch {
    return null
  }
}

export const isExpectedOAuthCallback = (callback: URL, request: CloudOAuthAuthorizationRequest) => {
  const expected = new URL(request.redirectUri)
  return (
    callback.protocol === expected.protocol &&
    callback.host === expected.host &&
    callback.username === "" &&
    callback.password === "" &&
    callback.origin === expected.origin &&
    callback.pathname === expected.pathname &&
    callback.hash === "" &&
    callback.searchParams.get("state") === request.state &&
    callback.searchParams.getAll("state").length === 1 &&
    callback.searchParams.getAll("code").length === 1 &&
    /^[A-Za-z0-9_-]{20,128}$/.test(callback.searchParams.get("code") ?? "") &&
    [...callback.searchParams.keys()].every((key) => key === "code" || key === "state")
  )
}

const readCloudConnectionRequest = (): CloudConnectionRequest | null | undefined => {
  const parameters = new URLSearchParams(window.location.search)
  if (!parameters.has("magi-connect")) return undefined
  try {
    if (parameters.get("magi-connect") !== "1") throw new Error()
    const returnOrigin = parameters.get("returnOrigin") ?? ""
    const state = parameters.get("state") ?? ""
    if (normalizeServerOrigin(returnOrigin) !== returnOrigin || !/^[A-Za-z0-9_-]{20,128}$/.test(state))
      throw new Error()
    return { returnOrigin, state }
  } catch {
    return null
  }
}

const randomConnectionState = () => {
  const bytes = crypto.getRandomValues(new Uint8Array(18))
  return btoa(String.fromCharCode(...bytes))
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/=+$/, "")
}

const isConnectionMessage = (
  value: unknown,
  state: string,
): value is { readonly type: typeof CLOUD_CONNECTION_MESSAGE; readonly state: string; readonly grant: string } =>
  typeof value === "object" &&
  value !== null &&
  "type" in value &&
  value.type === CLOUD_CONNECTION_MESSAGE &&
  "state" in value &&
  value.state === state &&
  "grant" in value &&
  typeof value.grant === "string" &&
  Boolean(value.grant)

const referrerOrigin = () => {
  try {
    return document.referrer ? new URL(document.referrer).origin : undefined
  } catch {
    return undefined
  }
}

const firebaseError = (error: unknown) => {
  if (typeof error === "object" && error && "code" in error && typeof error.code === "string") {
    if (error.code === "auth/popup-closed-by-user")
      return "Google sign-in did not return a result. Sign out below, then try again and choose your Google account."
    if (error.code === "auth/popup-blocked")
      return "Allow pop-ups for this cloud server, then try Google sign-in again."
    if (error.code === "auth/web-storage-unsupported")
      return "Google sign-in could not access browser storage. Allow storage for this cloud and Firebase, or use email."
    if (error.code === "auth/network-request-failed")
      return "Could not reach Firebase. Check your connection and try again."
    if (error.code === "auth/email-already-in-use") return "An account already exists for this email."
    if (error.code === "auth/invalid-credential") return "Email or password is incorrect."
    if (error.code === "auth/weak-password") return "Use a password with at least six characters."
  }
  return errorMessage(error)
}

const errorMessage = (error: unknown) =>
  error instanceof Error && error.message ? error.message : "The selected Magi server is temporarily unavailable."

export const loadSameOriginAccount = (
  client: Pick<ApiClient, "getAccount">,
  serverOrigin: string,
  appOrigin: string,
) => {
  if (serverOrigin !== appOrigin) return Promise.resolve(undefined)
  return client.getAccount().catch((reason: unknown) => {
    if (reason instanceof ApiError && reason.status === 401) return undefined
    throw reason
  })
}

export const signOutCloudAccount = async (
  serverOrigin: string,
  applicationOrigin: string,
  signOutFirebase: () => Promise<void>,
  cookieClient: Pick<ApiClient, "logout"> = createApiClient({ origin: serverOrigin }),
) => {
  // A bearer-authenticated client omits cookies, so clear the same-origin session with a cookie-only client.
  if (serverOrigin === applicationOrigin)
    await cookieClient.logout().catch((reason: unknown) => {
      if (!(reason instanceof ApiError) || reason.status !== 401) throw reason
    })
  await signOutFirebase()
}
