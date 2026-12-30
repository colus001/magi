import { liteAdaptor } from "mathjax-full/js/adaptors/liteAdaptor.js"
import { RegisterHTMLHandler } from "mathjax-full/js/handlers/html.js"
import { TeX } from "mathjax-full/js/input/tex.js"
import { mathjax } from "mathjax-full/js/mathjax.js"
import { SVG } from "mathjax-full/js/output/svg.js"

const adaptor = liteAdaptor()
RegisterHTMLHandler(adaptor)

export function mathSvg(source: string, display: boolean) {
  if (!source || source.length > 2048) return
  try {
    // Isolate macro definitions and allow only local base TeX commands.
    const document = mathjax.document("", {
      InputJax: new TeX({ packages: ["base"], maxMacros: 500, maxBuffer: 4096 }),
      OutputJax: new SVG({ fontCache: "none" }),
    })
    const svg = adaptor.firstChild(document.convert(source, { display }))
    if (!svg || !("attributes" in svg) || adaptor.kind(svg) !== "svg") return
    const xml = adaptor.outerHTML(svg)
    if (xml.includes('data-mml-node="merror"') || xml.length > 500_000) return
    const [, , w, h] = adaptor.getAttribute(svg, "viewBox").split(/\s+/).map(Number)
    if (!w || !h || w <= 0 || h <= 0 || w > 200000 || h > 20000) return
    const scale = display ? 0.019 : 0.017
    return { xml, width: Math.ceil(w * scale), height: Math.ceil(h * scale) }
  } catch {
    return
  }
}
