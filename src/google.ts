import type { GoogleReview, ReviewsSnapshot } from "./types.js"
import type { PublicReview, PublicReviewsDisplay } from "./next/display.js"
import { getPublicReviews } from "./reconcile.js"

export function googleReviewLinks(placeId: string, businessName: string, reviewsUri: string) {
  const profile = new URL("https://www.google.com/maps/search/")
  profile.search = new URLSearchParams({ api: "1", query: businessName, query_place_id: placeId }).toString()
  if (!placeId.trim() || !businessName.trim() || !isGoogleUrl(reviewsUri, "reviewUrl")) {
    throw new Error("Expected a Google Maps listing and reviews URI")
  }
  return { profile: profile.href, reviews: new URL(reviewsUri).href }
}

export function isGoogleUrl(value: string, key: "reviewUrl" | "profileImageUrl"): boolean {
  if (!URL.canParse(value)) return false
  const u = new URL(value)
  if (u.protocol !== "https:" || u.username || u.password || u.port) return false
  return key === "profileImageUrl"
    ? u.hostname.endsWith(".googleusercontent.com")
    : (u.hostname === "www.google.com" || u.hostname === "google.com" || u.hostname === "maps.google.com") &&
      /^\/maps\/(reviews|place|contrib|search)(\/|$)/.test(u.pathname)
}

export function isFreshReviewDate(value: string | null | undefined, days: number, now = Date.now()): boolean {
  const age = now - Date.parse(value ?? "")
  return age >= -300_000 && age <= days * 86_400_000
}

export function reviewsAreStale(snapshot: ReviewsSnapshot, days = 14, now = Date.now()): boolean {
  const locations = Object.values(snapshot.metadata.perLocation)
  return !!snapshot.readState?.stale || !isFreshReviewDate(snapshot.lastUpdated, days, now) ||
    !locations.length || locations.some(loc => !isFreshReviewDate(loc.lastResultAt, days, now) ||
      (loc.listing && !isFreshReviewDate(loc.listing.observedAt, days, now)))
}

/** Select quotes without changing the listing totals. Resolve edits before filtering by stars. */
export function selectRecentReviews<T extends PublicReview>(
  reviews: readonly T[],
  options: { limit: number; rating?: GoogleReview["rating"]; matches?: (review: T) => boolean },
): T[] {
  if (!Number.isSafeInteger(options.limit) || options.limit < 0) throw new RangeError("Invalid review limit")
  const unique = new Map<string, T>()
  for (const review of reviews) {
    if (!review.id.trim() || !Number.isFinite(Date.parse(review.publishedAt))) continue
    const key = JSON.stringify([review.locationKey, review.id])
    const previous = unique.get(key)
    if (!previous || Date.parse(previous.publishedAt) <= Date.parse(review.publishedAt)) unique.set(key, review)
  }
  return [...unique.values()]
    .filter(r => r.text.trim() && (!options.rating || r.rating === options.rating) && (!options.matches || options.matches(r)))
    .sort((a, b) => Date.parse(b.publishedAt) - Date.parse(a.publishedAt) || a.id.localeCompare(b.id))
    .slice(0, options.limit)
}

/** Minimal single-location feed. No reviewer profiles, replies or internal sync fields. */
export function locationDisplay(
  snapshot: ReviewsSnapshot | null,
  locationKey: string,
  options: {
    staleAfterDays?: number
    now?: number
    limit?: number
    abbreviateNames?: boolean
    select?: (reviews: readonly PublicReview[]) => readonly PublicReview[]
  } = {},
): PublicReviewsDisplay | null {
  const loc = snapshot?.metadata.perLocation[locationKey]
  const listing = loc?.listing
  if (!snapshot || !loc || !listing || !Number.isSafeInteger(listing.count) || listing.count < 0 ||
      !(listing.count === 0 ? listing.rating === 0 : listing.rating >= 1 && listing.rating <= 5)) return null
  const { now = Date.now(), staleAfterDays = 14 } = options
  const stale = !!snapshot.readState?.stale || !isFreshReviewDate(loc.lastResultAt, staleAfterDays, now) ||
    !isFreshReviewDate(listing.observedAt, staleAfterDays, now)
  const eligible = getPublicReviews(snapshot).filter(r => r.locationKey === locationKey &&
    Number.isInteger(r.rating) && r.rating >= 1 && r.rating <= 5 && Date.parse(r.publishedAt) <= now &&
    r.authorName.trim() && (!r.reviewUrl || isGoogleUrl(r.reviewUrl, "reviewUrl")))
  const candidates = selectRecentReviews(eligible, { limit: listing.count })
    .map(({ id, authorName, text, rating, publishedAt, reviewUrl }) => {
      const names = authorName.trim().split(/\s+/)
      const name = options.abbreviateNames && names.length > 1 ? names[0] + " " + Array.from(names.at(-1)!)[0] + "." : authorName
      return { id, locationKey, text, rating, authorName: name, publishedAt, ...(reviewUrl ? { reviewUrl } : {}) }
    })
  // Select from the whole listing before applying the response cap. Never serialize
  // extra fields or arbitrary objects returned by a consumer's selector.
  const ids = options.select ? new Set(options.select(candidates).map(r => r.id)) : undefined
  const reviews = selectRecentReviews(candidates, { limit: options.limit ?? 100, matches: r => !ids || ids.has(r.id) })
  return { reviews, meta: { stale, lastUpdated: listing.observedAt, totalReviews: listing.count, averageRating: listing.rating } }
}
