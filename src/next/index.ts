import { createReviewsClient, type ReviewsClient } from "../client.js"
import { isGoogleUrl, locationDisplay, reviewsAreStale } from "../google.js"
import { ReviewsError } from "../errors.js"
import type { GoogleReview, LocationSyncMetadata, ReviewLocation, ReviewsConfig, ReviewSyncMode } from "../types.js"
import type { PublicReview } from "./display.js"

const GATEWAY_ERROR_CODES = new Set(["dataforseo_billing", "dataforseo_request_failed", "task_rejected"])
const MAX_POSTBACK_BYTES = 10 * 1024 * 1024
const DEFAULT_REVIEWS_API_CACHE_CONTROL = "no-store"

class PayloadTooLargeError extends Error {}

/**
 * Reads a request body via its stream, aborting as soon as the running total
 * exceeds `maxBytes` — never buffering more than that, and never relying on
 * `Content-Length` alone (a header-less or lying request is still capped).
 */
async function readBodyCapped(request: Request, maxBytes: number): Promise<Uint8Array> {
  const reader = request.body?.getReader()
  if (!reader) {
    const buf = new Uint8Array(await request.arrayBuffer())
    if (buf.byteLength > maxBytes) throw new PayloadTooLargeError()
    return buf
  }

  const chunks: Uint8Array[] = []
  let total = 0
  for (;;) {
    const { done, value } = await reader.read()
    if (done) break
    if (value) {
      total += value.byteLength
      if (total > maxBytes) {
        await reader.cancel().catch(() => {})
        throw new PayloadTooLargeError()
      }
      chunks.push(value)
    }
  }

  const out = new Uint8Array(total)
  let offset = 0
  for (const chunk of chunks) {
    out.set(chunk, offset)
    offset += chunk.byteLength
  }
  return out
}

interface PublicLocationMeta {
  count: number
  rating: number
  lastSyncMode: ReviewSyncMode | null
  lastResultAt?: string
}

export interface CreateReviewsHandlersOptions {
  /** `Cache-Control` header value for `reviewsApiGET`. Default: `"no-store"`. */
  reviewsApiCacheControl?: string
  staleAfterDays?: number
}

function toPublicLocationMeta(loc: LocationSyncMetadata): PublicLocationMeta {
  return {
    count: loc.count,
    rating: loc.rating,
    lastSyncMode: loc.lastSyncMode,
    ...(loc.lastResultAt !== undefined ? { lastResultAt: loc.lastResultAt } : {}),
  }
}

/** Strips internal fields (`displayable`, `pendingRemovalAt`) before a review is serialized to the public API. */
function toPublicReview(review: GoogleReview): PublicReview {
  return {
    id: review.id,
    locationKey: review.locationKey,
    authorName: review.authorName,
    rating: review.rating,
    text: review.text,
    publishedAt: review.publishedAt,
    ...(review.relativeTime !== undefined ? { relativeTime: review.relativeTime } : {}),
    ...(review.reviewUrl && isGoogleUrl(review.reviewUrl, "reviewUrl") ? { reviewUrl: review.reviewUrl } : {}),
    ...(review.profileImageUrl && isGoogleUrl(review.profileImageUrl, "profileImageUrl") ? { profileImageUrl: review.profileImageUrl } : {}),
    ...(review.ownerReply !== undefined ? { ownerReply: review.ownerReply } : {}),
  }
}

export function createReviewsHandlers(
  client: ReviewsClient,
  options: CreateReviewsHandlersOptions = {},
): {
  refreshReviewsGET(request: Request): Promise<Response>
  dataforseoWebhookPOST(request: Request): Promise<Response>
  dataforseoWebhookGET(): Response
  reviewsApiGET(): Promise<Response>
} {
  const reviewsApiCacheControl = options.reviewsApiCacheControl ?? DEFAULT_REVIEWS_API_CACHE_CONTROL
  async function refreshReviewsGET(request: Request): Promise<Response> {
    if (!client.isCronAuthorized(request.headers)) {
      return Response.json({ ok: false, error: "unauthorized" }, { status: 401 })
    }

    const url = new URL(request.url)
    const forceFull = url.searchParams.get("initial") === "true"

    try {
      const result = await client.runRefresh({ forceFull })
      if (result.rejected.length) {
        const partial = result.accepted.length > 0
        return Response.json({ ...result, rejected: result.rejected.map(({ locationKey, statusCode }) => ({ locationKey, statusCode })),
          ok: false, error: partial ? "partial_rejection" : "task_rejected" },
          { status: partial ? 207 : 502 })
      }
      return Response.json(result, { status: 200 })
    } catch (error) {
      if (error instanceof ReviewsError) {
        if (error.code === "not_configured") {
          client.reportError(error, { handler: "refreshReviewsGET", code: error.code })
          return Response.json({ ok: false, error: "not_configured", missing: error.extra?.missing }, { status: 503 })
        }
        if (GATEWAY_ERROR_CODES.has(error.code)) {
          client.reportError(error, { handler: "refreshReviewsGET", code: error.code })
          return Response.json({ ok: false, error: error.code }, { status: 502 })
        }
        client.reportError(error, { handler: "refreshReviewsGET", code: error.code })
        return Response.json({ ok: false, error: "internal_error" }, { status: 500 })
      }
      client.reportError(error, { handler: "refreshReviewsGET", code: "unknown" })
      return Response.json({ ok: false, error: "internal_error" }, { status: 500 })
    }
  }

  async function dataforseoWebhookPOST(request: Request): Promise<Response> {
    const query = new URL(request.url).searchParams

    // Authenticate before touching the body at all: an unauthorized caller
    // never causes us to read (or buffer) anything they sent.
    if (!client.isWebhookAuthorized(query)) {
      return Response.json({ ok: false, error: "unauthorized" }, { status: 401 })
    }

    const contentLengthHeader = request.headers.get("content-length")
    let contentLength: number | undefined
    if (contentLengthHeader !== null) {
      const parsed = Number(contentLengthHeader)
      if (!Number.isInteger(parsed) || parsed < 0) {
        return Response.json({ ok: false, error: "invalid_content_length" }, { status: 400 })
      }
      contentLength = parsed
      if (contentLength > MAX_POSTBACK_BYTES) {
        return Response.json({ ok: false, error: "payload_too_large" }, { status: 400 })
      }
    }

    let bytes: Uint8Array
    try {
      bytes = await readBodyCapped(request, MAX_POSTBACK_BYTES)
    } catch (error) {
      if (error instanceof PayloadTooLargeError) {
        return Response.json({ ok: false, error: "payload_too_large" }, { status: 400 })
      }
      client.reportError(error, { handler: "dataforseoWebhookPOST" })
      return Response.json({ ok: false, error: "internal_error" }, { status: 500 })
    }

    try {
      const result = await client.handlePostback({
        bytes,
        query,
        ...(contentLength !== undefined ? { contentLength } : {}),
      })
      return Response.json(result.body, { status: result.status })
    } catch (error) {
      client.reportError(error, { handler: "dataforseoWebhookPOST" })
      return Response.json({ ok: false, error: "internal_error" }, { status: 500 })
    }
  }

  function dataforseoWebhookGET(): Response {
    return Response.json({ ok: true, service: "reviews-webhook" }, { status: 200 })
  }

  async function reviewsApiGET(): Promise<Response> {
    let snapshot: Awaited<ReturnType<ReviewsClient["readSnapshot"]>>
    try {
      snapshot = await client.readSnapshot()
    } catch {
      // storage.readForDisplay already reported this failure before throwing.
      return Response.json(
        { ok: false, error: "storage_unavailable" },
        { status: 503, headers: { "Cache-Control": "no-store" } },
      )
    }
    const reviews = client.getPublicReviews(snapshot).map(toPublicReview)

    const meta = snapshot
      ? {
          stale: reviewsAreStale(snapshot, options.staleAfterDays),
          lastUpdated: snapshot.lastUpdated,
          totalReviews: snapshot.metadata.totalReviews,
          averageRating: snapshot.metadata.averageRating,
          perLocation: Object.fromEntries(
            Object.entries(snapshot.metadata.perLocation).map(([key, loc]) => [key, toPublicLocationMeta(loc)]),
          ),
        }
      : { stale: false, lastUpdated: null, totalReviews: 0, averageRating: 0, perLocation: {} }

    return Response.json({ reviews, meta }, { status: 200, headers: { "Cache-Control": reviewsApiCacheControl } })
  }

  return { refreshReviewsGET, dataforseoWebhookPOST, dataforseoWebhookGET, reviewsApiGET }
}

export { fetchPublicReviewsDisplay } from "./display.js"
export type { PublicReview, PublicReviewsDisplay } from "./display.js"

/** Single Google listing on Vercel. No task is submitted by construction or a page read. */
export function createVercelReviews(options: {
  businessName: string
  location: ReviewLocation & { identifier: { placeId: string } | { cid: string } }
  publicBaseUrl: string
  hooks: ReviewsConfig["hooks"]
  sync?: ReviewsConfig["sync"]
  env?: Record<string, string | undefined>
  displayLimit?: number
  select?: (reviews: readonly PublicReview[]) => readonly PublicReview[]
}) {
  const env = options.env ?? process.env
  const storeId = env.REVIEWS_BLOB_STORE_ID || env.BLOB_STORE_ID
  const secret = env.DATAFORSEO_WEBHOOK_SECRET ?? ""
  const cron = env.CRON_SECRET ?? ""
  const client = createReviewsClient({
    businessName: options.businessName,
    locations: [options.location],
    webhook: { secret, publicBaseUrl: options.publicBaseUrl },
    cron: { secret: cron },
    dataforseo: { login: env.DATAFORSEO_USERNAME ?? "", password: env.DATAFORSEO_PASSWORD ?? "" },
    storage: storeId ? { storeId, requireListingIdentity: true } : {},
    hooks: options.hooks,
    sync: { recoverPendingOnly: true, ...options.sync },
  })
  const handlers = createReviewsHandlers(client)
  const headers = { "Cache-Control": "no-store", "X-Robots-Tag": "noindex" }
  const unavailable = () => Response.json({ ok: false, error: "reviews_unavailable" }, { status: 503, headers })
  const active = env.VERCEL_ENV === "production" && !!storeId
  const writable = active && secret.length >= 32 && cron.length >= 32 && secret !== cron
  return {
    refreshGET: async (request: Request) => writable ? handlers.refreshReviewsGET(request) : unavailable(),
    webhookPOST: async (request: Request) => writable ? handlers.dataforseoWebhookPOST(request) : unavailable(),
    async displayGET() {
      if (!active) return unavailable()
      try {
        const snapshot = await client.readSnapshot()
        if (snapshot?.metadata.businessName !== options.businessName) return unavailable()
        const display = locationDisplay(snapshot, options.location.key, {
          staleAfterDays: options.sync?.staleAfterDays ?? 14,
          limit: options.displayLimit ?? 100,
          abbreviateNames: true,
          ...(options.select ? { select: options.select } : {}),
        })
        return display && !display.meta.stale ? Response.json(display, { headers }) : unavailable()
      } catch {
        return unavailable()
      }
    },
  }
}
