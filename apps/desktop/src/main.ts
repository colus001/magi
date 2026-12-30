import { app, BrowserWindow, dialog, shell, type WebContents } from "electron"
import { dirname, join, resolve } from "node:path"
import { setTimeout as delay } from "node:timers/promises"
import { fileURLToPath } from "node:url"
import { startLocalServer, type LocalServer } from "@magi/local"
import { isCloudConnectionUrl, isHttpUrl, isHttpsUrl } from "./link-policy"
import { DesktopBrowser } from "./browser"
import { createI18n, resolveLocale, translator } from "@magi/i18n"

const userDataOverride = process.env.MAGI_DESKTOP_USER_DATA_DIR?.trim()
if (userDataOverride) app.setPath("userData", resolve(userDataOverride))
const development = !app.isPackaged && process.argv.includes("--dev")
const gotSingleInstanceLock = app.requestSingleInstanceLock()
if (!gotSingleInstanceLock) app.quit()

let mainWindow: BrowserWindow | undefined
let localServer: LocalServer | undefined
let startupPromise: Promise<void> | undefined
let quitting = false
let shutdownComplete = false
let shutdownPromise: Promise<void> | undefined
const researchBrowser = new DesktopBrowser()

const secureWindowOptions = {
  contextIsolation: true,
  nodeIntegration: false,
  sandbox: true,
  webSecurity: true,
} as const

const webRoot = () =>
  app.isPackaged
    ? join(process.resourcesPath, "web")
    : resolve(dirname(fileURLToPath(import.meta.url)), "../../web/dist")

const developmentRendererUrl = () => {
  const port = Number(process.env.MAGI_WEB_PORT ?? "3436")
  if (!Number.isInteger(port) || port < 1 || port > 65_535)
    throw new Error("MAGI_WEB_PORT must be an integer from 1 to 65535")
  return `http://127.0.0.1:${port}`
}

const waitForRenderer = async (url: string) => {
  for (let attempt = 0; attempt < 150; attempt++) {
    if (quitting) return
    try {
      if ((await fetch(url, { signal: AbortSignal.timeout(1_000) })).ok) return
    } catch {}
    await delay(100)
  }
  throw new Error(`Magi web development server did not become ready at ${url}`)
}

const openExternal = (url: string) => {
  if (isHttpUrl(url)) void shell.openExternal(url)
}

const configureIdentityPopup = (contents: WebContents) => {
  contents.setWindowOpenHandler(({ url }) => {
    openExternal(url)
    return { action: "deny" }
  })
  contents.on("will-navigate", (event, url) => {
    if (isHttpsUrl(url)) return
    event.preventDefault()
  })
}

const configureCloudConnectionPopup = (contents: WebContents, cloudOrigin: string) => {
  contents.setWindowOpenHandler(({ url }) => ({
    action: isHttpsUrl(url) ? "allow" : "deny",
    overrideBrowserWindowOptions: { webPreferences: secureWindowOptions },
  }))
  contents.on("will-navigate", (event, url) => {
    if (isHttpUrl(url) && new URL(url).origin === cloudOrigin) return
    event.preventDefault()
    openExternal(url)
  })
  contents.on("did-create-window", (window) => configureIdentityPopup(window.webContents))
}

const configureMainWindow = (window: BrowserWindow, applicationOrigin: string) => {
  window.webContents.setWindowOpenHandler(({ url }) => {
    if (isCloudConnectionUrl(url, applicationOrigin)) {
      return {
        action: "allow",
        overrideBrowserWindowOptions: {
          parent: window,
          width: 560,
          height: 760,
          webPreferences: secureWindowOptions,
        },
      }
    }
    openExternal(url)
    return { action: "deny" }
  })
  window.webContents.on("will-navigate", (event, url) => {
    if (new URL(url).origin === applicationOrigin) return
    event.preventDefault()
    openExternal(url)
  })
  window.webContents.on("did-create-window", (child, details) => {
    if (!isCloudConnectionUrl(details.url, applicationOrigin)) {
      child.destroy()
      return
    }
    configureCloudConnectionPopup(child.webContents, new URL(details.url).origin)
  })
}

const createMainWindow = async () => {
  if (!localServer || quitting) return
  const url = development ? developmentRendererUrl() : localServer.origin
  if (development) await waitForRenderer(url)
  if (quitting) return
  const window = new BrowserWindow({
    title: "Magi",
    width: 1180,
    height: 800,
    minWidth: 780,
    minHeight: 600,
    show: false,
    backgroundColor: "#ffffff",
    webPreferences: secureWindowOptions,
  })
  mainWindow = window
  configureMainWindow(window, new URL(url).origin)
  window.once("ready-to-show", () => window.show())
  window.on("closed", () => {
    if (mainWindow === window) mainWindow = undefined
  })
  await window.loadURL(url)
}

const focusMainWindow = () => {
  if (quitting) return
  if (!mainWindow) {
    void createMainWindow()
    return
  }
  if (mainWindow.isMinimized()) mainWindow.restore()
  mainWindow.show()
  mainWindow.focus()
}

const shutdown = (): Promise<void> => {
  if (shutdownPromise) return shutdownPromise
  quitting = true
  const current = (async () => {
    if (mainWindow && !mainWindow.isDestroyed()) mainWindow.destroy()
    await startupPromise?.catch(() => undefined)
    await localServer?.shutdown()
    researchBrowser.release("")
  })()
  shutdownPromise = current
  return current
}

app.on("second-instance", focusMainWindow)
app.on("activate", focusMainWindow)
app.on("window-all-closed", () => {
  if (process.platform !== "darwin") app.quit()
})
app.on("before-quit", (event) => {
  if (shutdownComplete) return
  event.preventDefault()
  void shutdown().finally(() => {
    shutdownComplete = true
    app.quit()
  })
})
process.once("SIGINT", () => app.quit())
process.once("SIGTERM", () => app.quit())

if (gotSingleInstanceLock) {
  startupPromise = app.whenReady().then(async () => {
    app.userAgentFallback = `${app.userAgentFallback} MagiDesktop/${app.getVersion()}`
    localServer = await startLocalServer({
      webRoot: development ? undefined : webRoot(),
      log: console.log,
      runDiagnostics: development,
      desktopWebfetch: true,
      browser: researchBrowser,
    })
    if (quitting) return
    await createMainWindow()
  })
  void startupPromise.catch(async (error: unknown) => {
    const message = error instanceof Error ? error.message : String(error)
    if (!quitting) {
      const t = translator(createI18n(resolveLocale("system", app.getPreferredSystemLanguages())))
      dialog.showErrorBox(t("Magi could not start"), message)
    }
    await shutdown().catch(() => undefined)
    shutdownComplete = true
    app.quit()
  })
}
