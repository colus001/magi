// Adapted from Hena's self-contained loopback OAuth callback page.

export const oauthCallbackPage = {
  confirmation: (pin: string) =>
    renderDocument(
      pin,
      "Magi · OpenFolio",
      "Enter this code in Magi only if you started this connection. Never share it. 직접 연결을 시작한 경우에만 Magi에 이 코드를 입력하세요. 다른 사람에게 알려주지 마세요.",
      "success",
      false,
    ),
  success: (message = "Magi is now connected to ChatGPT.") =>
    renderDocument(
      "Authorization successful",
      message,
      "Return to Magi. You can close this tab if it remains open.",
      "success",
      true,
    ),
  error: (detail: string, message = "Magi couldn't finish connecting to ChatGPT.") =>
    renderDocument("Authorization failed", message, detail, "error", false),
}

export const oauthCallbackHeaders = () => ({
  "Content-Type": "text/html; charset=utf-8",
  "Cache-Control": "no-store",
  "Content-Security-Policy": "default-src 'none'; style-src 'unsafe-inline'; script-src 'unsafe-inline'",
})

const renderDocument = (
  title: string,
  message: string,
  detail: string,
  status: "success" | "error",
  autoClose: boolean,
) => `<!doctype html>
<html lang="en">
  <head>
    <meta charset="utf-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1" />
    <meta name="robots" content="noindex" />
    <title>${escapeHtml(status === "success" && !autoClose ? message : title)} · Magi</title>
    <style>
      :root { color-scheme: light dark; --bg:#f7f7f2; --card:#fff; --text:#11120f; --muted:#686b61; --rule:#d9dbd1; --accent:#c8ff36; --error:#b42318; }
      @media (prefers-color-scheme: dark) { :root { --bg:#11120f; --card:#191a17; --text:#f7f7f2; --muted:#a8aa9f; --rule:#34362f; --error:#ff8a7a; } }
      * { box-sizing:border-box; }
      body { min-height:100vh; margin:0; display:grid; place-items:center; padding:24px; background:var(--bg); color:var(--text); font-family:ui-sans-serif,system-ui,-apple-system,BlinkMacSystemFont,"Segoe UI",sans-serif; }
      main { width:min(100%,28rem); padding:2.25rem 2rem 1.75rem; text-align:center; background:var(--card); border:1px solid var(--rule); border-radius:14px; box-shadow:0 16px 48px -6px rgba(0,0,0,.12); }
      .brand { display:inline-grid; place-items:center; width:38px; height:38px; margin-bottom:1.5rem; color:#11120f; background:var(--accent); border-radius:9px; font-weight:750; }
      .status { width:30px; height:30px; margin:0 auto 1rem; display:grid; place-items:center; border:2px solid ${status === "success" ? "var(--accent)" : "var(--error)"}; border-radius:999px; font-weight:700; }
      h1 { margin:0; font-size:1.2rem; font-weight:620; }
      p { margin:.55rem 0 0; color:var(--muted); line-height:1.5; }
      pre { margin:1.2rem 0 0; padding:.75rem; overflow:auto; color:var(--error); background:color-mix(in srgb,var(--error) 8%,transparent); border:1px solid color-mix(in srgb,var(--error) 28%,transparent); border-radius:8px; font: .8rem/1.5 ui-monospace,SFMono-Regular,Menlo,monospace; text-align:left; white-space:pre-wrap; }
    </style>
  </head>
  <body>
    <main role="status" aria-live="polite">
      <div class="brand" aria-label="Magi">M</div>
      <div class="status" aria-hidden="true">${status === "success" ? "✓" : "×"}</div>
      <h1>${escapeHtml(title)}</h1>
      <p>${escapeHtml(message)}</p>
      ${status === "error" ? `<pre>${escapeHtml(detail)}</pre>` : `<p>${escapeHtml(detail)}</p>`}
    </main><script>try{history.replaceState(null,"",location.pathname)}catch(e){}${autoClose ? "setTimeout(function(){try{window.close()}catch(e){}},1200)" : ""}</script>
  </body>
</html>`

const escapeHtml = (value: string) =>
  value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;")
