import { isFreshReviewDate, isGoogleUrl } from "../google.js"

/** The data already exposed by the public reviews route; never a Blob snapshot. */
export interface PublicReview {
  id: string
  locationKey: string
  authorName: string
  rating: 1 | 2 | 3 | 4 | 5
  text: string
  publishedAt: string
  relativeTime?: string
  reviewUrl?: string
  profileImageUrl?: string
  ownerReply?: { text: string; publishedAt?: string }
}

export interface PublicReviewsDisplay {
  reviews: PublicReview[]
  meta: {
    stale: boolean
    lastUpdated: string | null
    totalReviews: number
    averageRating: number
  }
}

type Fetch = (url: string, init: RequestInit) => Promise<Response>

function record(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value)
}

function optionalText(value: Record<string, unknown>, key: string): string | undefined {
  const item = value[key]
  if (typeof item === "string") return item
  if (item !== undefined) throw new Error("Invalid public reviews payload")
  return undefined
}

function parseReview(value: unknown): PublicReview {
  if (!record(value)) throw new Error("Invalid public reviews payload")
  const { id, locationKey, authorName, rating, text, publishedAt, ownerReply } = value
  if (typeof id !== "string" || typeof locationKey !== "string" ||
      typeof authorName !== "string" || typeof text !== "string" ||
      typeof publishedAt !== "string" || !Number.isFinite(Date.parse(publishedAt)) ||
      (rating !== 1 && rating !== 2 && rating !== 3 && rating !== 4 && rating !== 5)) {
    throw new Error("Invalid public reviews payload")
  }
  const review: PublicReview = { id, locationKey, authorName, rating, text, publishedAt }
  for (const key of ["relativeTime", "reviewUrl", "profileImageUrl"] as const) {
    const item = optionalText(value, key)
    if (item !== undefined && (key === "relativeTime" || isGoogleUrl(item, key))) review[key] = item
  }
  if (ownerReply !== undefined) {
    if (!record(ownerReply) || typeof ownerReply.text !== "string") throw new Error("Invalid public reviews payload")
    const publishedAt = optionalText(ownerReply, "publishedAt")
    review.ownerReply = { text: ownerReply.text, ...(publishedAt !== undefined ? { publishedAt } : {}) }
  }
  return review
}

const MAX_PUBLIC_REVIEWS_BYTES = 2 * 1024 * 1024

async function readPublicPayload(response: Response): Promise<unknown> {
  const reader = response.body?.getReader()
  if (!reader) throw new Error("Missing public reviews payload")
  const decoder = new TextDecoder()
  let result = ""
  let size = 0
  try {
    for (;;) {
      const { done, value } = await reader.read()
      if (done) return JSON.parse(result + decoder.decode()) as unknown
      size += value.byteLength
      if (size > MAX_PUBLIC_REVIEWS_BYTES) {
        await reader.cancel().catch(() => {})
        throw new Error("Public reviews payload too large")
      }
      result += decoder.decode(value, { stream: true })
    }
  } finally {
    reader.releaseLock()
  }
}

/**
 * Reads the site's existing public API through a real request so page
 * regeneration does not need an OIDC context of its own. Only supply a trusted
 * canonical origin from deployment configuration, never a request Host header.
 * Callers can cache successful values and should handle failures outside that
 * cache so a transient read cannot replace the last good result.
 */
export async function fetchPublicReviewsDisplay(
  origin: string,
  options: { fetch?: Fetch; endpoint?: "/api/google-reviews" | "/api/reviews" | "/api/google-reviews/display"; rejectStale?: boolean; staleAfterDays?: number; locationKey?: string } = {},
): Promise<PublicReviewsDisplay> {
  const url = new URL(origin)
  if (url.protocol !== "https:" || url.username || url.password ||
      url.pathname !== "/" || url.search || url.hash) {
    throw new Error("Expected a bare HTTPS public reviews origin")
  }
  const endpoint = options.endpoint ?? "/api/google-reviews"
  if (endpoint !== "/api/google-reviews" && endpoint !== "/api/reviews" && endpoint !== "/api/google-reviews/display") {
    throw new Error("Unsupported public reviews endpoint")
  }
  const response = await (options.fetch ?? fetch)(new URL(endpoint, url).href, {
    headers: { Accept: "application/json" },
    cache: "no-store",
    credentials: "omit",
    redirect: "error",
    signal: AbortSignal.timeout(8_000),
  })
  if (!response.ok) throw new Error(`Public reviews API returned HTTP ${response.status}`)
  const payload = await readPublicPayload(response)
  if (!record(payload) || !Array.isArray(payload.reviews) || !record(payload.meta)) {
    throw new Error("Invalid public reviews payload")
  }
  const { stale, lastUpdated, totalReviews, averageRating } = payload.meta
  if (typeof stale !== "boolean" ||
      (lastUpdated !== null && (typeof lastUpdated !== "string" || !Number.isFinite(Date.parse(lastUpdated)))) ||
      typeof totalReviews !== "number" || !Number.isSafeInteger(totalReviews) || totalReviews < 0 ||
      typeof averageRating !== "number" || !Number.isFinite(averageRating) || averageRating < 0 || averageRating > 5) {
    throw new Error("Invalid public reviews payload")
  }
  const expired = stale || !isFreshReviewDate(lastUpdated, options.staleAfterDays ?? 14)
  if (options.rejectStale !== false && expired) {
    throw new Error("No fresh public reviews snapshot")
  }
  const reviews = payload.reviews.map(parseReview)
  if (options.locationKey && reviews.some(review => review.locationKey !== options.locationKey)) {
    throw new Error("Unexpected review location")
  }
  return {
    reviews,
    meta: { stale: expired, lastUpdated, totalReviews, averageRating },
  }
}
