import { createElement } from "react"
import { renderToStaticMarkup } from "react-dom/server"
import { describe, expect, it } from "vitest"
import { ReviewCarousel } from "../src/react/index.js"

describe("optional ReviewCarousel", () => {
  it("keeps a single server-rendered copy of each card and source link in order", () => {
    const children = ["first", "second"].map(key => createElement("figure", { key },
      createElement("a", { href: "#" + key }, key)))
    const html = renderToStaticMarkup(createElement(ReviewCarousel, { children }))
    expect(html.match(/<figure>.*?<\/figure>/g)).toEqual([
      '<figure><a href="#first">first</a></figure>',
      '<figure><a href="#second">second</a></figure>',
    ])
    expect(html).toContain('aria-label="Google reviews"')
    expect(html).toContain('data-playing="false"')
    expect(html).not.toContain("<button")
    expect(html).not.toContain("<style")
  })

  it("supports per-site styles and accessible labels without hardcoding branding", () => {
    const html = renderToStaticMarkup(createElement(ReviewCarousel, {
      children: createElement("article", null, "<customer quote>"),
      autoScroll: false,
      label: "Avis clients",
      classNames: { root: "brand", viewport: "list" },
    }))
    expect(html).toContain('class="brand"')
    expect(html).toContain('class="list"')
    expect(html).toContain('aria-label="Avis clients"')
    expect(html).toContain("&lt;customer quote&gt;")
    expect(html).not.toContain("Google")
  })
})
