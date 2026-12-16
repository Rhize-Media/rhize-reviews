import { afterEach, describe, expect, it, vi } from "vitest"
import { fetchPublicReviewsDisplay } from "../src/next/index.js"

const origin = "https://example.com"
const date = new Date().toISOString()
const review = { id: "id", locationKey: "main", authorName: "Author", rating: 5, text: "", publishedAt: date }
const meta = { stale: false, lastUpdated: date, totalReviews: 23, averageRating: 4.7 }
const request = (value: unknown) => vi.fn(async () => Response.json(value))

afterEach(() => vi.restoreAllMocks())

describe("fetchPublicReviewsDisplay", () => {
  it("requires no OIDC context and consumes only the public display contract", async () => {
    const fetch = request({ reviews: [{ ...review, ownerReply: { text: "thanks", other: true }, displayable: true, pendingRemovalAt: date }], meta: { ...meta, perLocation: { main: { count: 23 } } } })
    await expect(fetchPublicReviewsDisplay(origin, { fetch })).resolves.toEqual({
      reviews: [{ ...review, ownerReply: { text: "thanks" } }], meta,
    })
    expect(fetch).toHaveBeenCalledWith(`${origin}/api/google-reviews`, {
      headers: { Accept: "application/json" }, cache: "no-store", credentials: "omit", redirect: "error", signal: expect.any(AbortSignal),
    })
  })

  it("accepts the compact payload and a genuine refreshed empty snapshot", async () => {
    await expect(fetchPublicReviewsDisplay(origin, {
      fetch: request({ reviews: [], meta: { ...meta, totalReviews: 0, averageRating: 0 } }),
    })).resolves.toEqual({ reviews: [], meta: { ...meta, totalReviews: 0, averageRating: 0 } })
  })

  it("supports the existing alternate site route", async () => {
    const fetch = request({ reviews: [review], meta })
    for (const endpoint of ["/api/reviews", "/api/google-reviews/display"] as const) {
      await fetchPublicReviewsDisplay(origin, { fetch, endpoint })
      expect(fetch).toHaveBeenCalledWith(`${origin}${endpoint}`, expect.anything())
    }
  })

  it("rejects endpoint failures, outage fallback and never-written snapshots", async () => {
    await expect(fetchPublicReviewsDisplay(origin, { fetch: async () => new Response("", { status: 503 }) })).rejects.toThrow("503")
    for (const altered of [{ ...meta, stale: true }, { ...meta, lastUpdated: null }]) {
      await expect(fetchPublicReviewsDisplay(origin, { fetch: request({ reviews: [], meta: altered }) })).rejects.toThrow("No fresh")
    }
  })

  it("rejects malformed or oversized payloads", async () => {
    await expect(fetchPublicReviewsDisplay(origin, { fetch: request({ reviews: [{ ...review, rating: 6 }], meta }) })).rejects.toThrow("Invalid")
    await expect(fetchPublicReviewsDisplay(origin, { fetch: async () => new Response(" ".repeat(2 * 1024 * 1024 + 1)) })).rejects.toThrow("too large")
  })

  it("rejects insecure or non-origin URL input without connecting", async () => {
    const fetch = request({})
    for (const input of ["http://example.com", "https://bad@example.com", `${origin}/other`, `${origin}?x=1`, `${origin}#x`]) {
      await expect(fetchPublicReviewsDisplay(input, { fetch })).rejects.toThrow("HTTPS")
    }
    expect(fetch).not.toHaveBeenCalled()
  })

  it("bounds a slow request with an abort signal", async () => {
    const controller = new AbortController()
    const timeout = vi.spyOn(AbortSignal, "timeout").mockReturnValue(controller.signal)
    const pending = fetchPublicReviewsDisplay(origin, { fetch: (_, { signal }) => new Promise((_, reject) => {
      signal?.addEventListener("abort", () => reject(signal.reason), { once: true })
    }) })
    controller.abort(new Error("test timeout"))
    await expect(pending).rejects.toThrow("test timeout")
    expect(timeout).toHaveBeenCalledWith(8_000)
  })
})
