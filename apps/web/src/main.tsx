import { lazy, StrictMode, Suspense } from "react"
import { createRoot } from "react-dom/client"
import { AuthenticatedApp } from "./auth"
import { resolveSymbolVariant, resolveWordmarkVariant } from "./brand"
import { defaultDesign, resolveAppearance } from "./design-options"
import { applyColorTheme, resolveColorTheme } from "./color-themes"
import "./styles.css"
import "./appearance.css"
import { WebLanguageProvider } from "./language"

const root = document.querySelector("#root")
if (!root) throw new Error("Root element not found")

const DesignPreview = lazy(() => import("./design-preview"))
const DesignPreviewApp = lazy(() => import("./design-preview-app"))
const ProviderManagement = lazy(() => import("./provider-management"))
const isProviderManagement = window.location.pathname === "/connect/providers"
const isDesignPreview = window.location.pathname === "/design"
const parameters = new URLSearchParams(window.location.search)
const previewApp = parameters.get("designPreview") === "1"
if (!isDesignPreview) {
  document.documentElement.dataset.appearance = resolveAppearance(
    parameters.get("appearance") ?? defaultDesign.appearance,
  ).id
  document.documentElement.dataset.symbol = resolveSymbolVariant(parameters.get("symbol") ?? defaultDesign.symbol)
  document.documentElement.dataset.wordmark = resolveWordmarkVariant(
    parameters.get("wordmark") ?? defaultDesign.wordmark,
  )
  applyColorTheme(document.documentElement, resolveColorTheme(parameters.get("color") ?? defaultDesign.color))
}

createRoot(root).render(
  <StrictMode>
    <WebLanguageProvider>
      {isProviderManagement ? (
        <Suspense fallback={<p role="status">Loading...</p>}>
          <ProviderManagement />
        </Suspense>
      ) : isDesignPreview || previewApp ? (
        <Suspense fallback={<p role="status">시안 불러오는 중…</p>}>
          {isDesignPreview ? <DesignPreview /> : <DesignPreviewApp />}
        </Suspense>
      ) : (
        <AuthenticatedApp />
      )}
    </WebLanguageProvider>
  </StrictMode>,
)

if (
  import.meta.env.PROD &&
  !isProviderManagement &&
  !navigator.userAgent.includes("MagiDesktop/") &&
  "serviceWorker" in navigator
) {
  window.addEventListener("load", () => void navigator.serviceWorker.register("/sw.js"))
}
