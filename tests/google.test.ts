import { describe, expect, it, vi } from "vitest"
import { createEmptySnapshot, googleReviewLinks, isGoogleUrl, locationDisplay, normalizeReviewItem,
  parseListingSummary, reviewsAreStale, selectRecentReviews, createConsoleReporter, ReviewsError } from "../src/index.js"
import { createVercelReviews, fetchPublicReviewsDisplay } from "../src/next/index.js"

const location = { key:"shop", displayName:"Shop", identifier:{placeId:"place"}, locationName:"California,United States" }
const at = new Date().toISOString()
const old = new Date(Date.now() - 20 * 86_400_000).toISOString()
const item = normalizeReviewItem({ review_id:"a", timestamp:at, rating:5, profile_name:"First Last", review_text:"Clean",
  review_url:"https://www.google.com/maps/reviews/data=a", owner_answer:"reply" }, "shop")!

describe("Google listing display", () => {
  it("chooses newest qualifying written reviews after edits, independently of supplied order", () => {
    const other = { ...item, id:"b", publishedAt:old }
    const rows = [other, item, {...item,id:"c",text:" "}]
    expect(selectRecentReviews(rows, {limit:1,rating:5})).toEqual([item])
    expect(selectRecentReviews([...rows,{...item,rating:2}], {limit:2,rating:5})).toEqual([other])
    expect(selectRecentReviews(rows, {limit:2,matches:r=>r.id==="b"})).toEqual([other])
  })
  it("uses listing counts, suppresses pending removals and exposes only display fields", () => {
    const s = createEmptySnapshot("Shop", [location], at)
    expect(locationDisplay(s, "shop")).toBeNull()
    s.metadata.perLocation.shop = {count:2,rating:5,lastSyncMode:"full",lastResultAt:at,listing:{count:122,rating:4.8,observedAt:at}}
    s.reviews = [item,{...item,id:"b",pendingRemovalAt:at},{...item,id:"c",locationKey:"other"}]
    const display = locationDisplay(s, "shop", {abbreviateNames:true})!
    expect(display.reviews).toHaveLength(1)
    expect(display.reviews[0]?.authorName).toBe("First L.")
    expect(display.reviews[0]).not.toHaveProperty("ownerReply")
    expect(display.meta).toEqual({ totalReviews:122,averageRating:4.8,stale:false,lastUpdated:at })
    expect(locationDisplay(s, "shop", {select: () => []})?.reviews).toEqual([])
    s.reviews.push({...item, id:"older", publishedAt:old})
    expect(locationDisplay(s, "shop", {limit:1,select:rows => rows.slice(-1)})?.reviews[0]?.id).toBe("older")
    expect(reviewsAreStale(s)).toBe(false)
    s.metadata.perLocation.shop.listing!.observedAt = old
    expect(reviewsAreStale(s)).toBe(true)
    expect(locationDisplay(s,"shop")?.meta.stale).toBe(true)
    expect(parseListingSummary({rating:9,reviews_count:-6})).toEqual({})
  })
  it("checks source age, location and Google URLs at the network boundary", async () => {
    const meta = { stale:false,lastUpdated:at,totalReviews:1,averageRating:5 }
    const fetch = async () => Response.json({reviews:[{...item,reviewUrl:"javascript:alert(1)"}],meta})
    await expect(fetchPublicReviewsDisplay("https://example.org",{fetch,locationKey:"other"})).rejects.toThrow("location")
    expect((await fetchPublicReviewsDisplay("https://example.org",{fetch})).reviews[0]).not.toHaveProperty("reviewUrl")
    await expect(fetchPublicReviewsDisplay("https://example.org",{fetch:async()=>Response.json({reviews:[],meta:{...meta,lastUpdated:old}})})).rejects.toThrow("fresh")
    const link = "https://www.google.com/maps/place//data=listing"
    expect(googleReviewLinks("place","Shop",link).reviews).toBe(link)
    for (const url of ["https://evil.google.com/maps/place/", "https://www.google.com/url", "https://user@google.com/maps/place/"]) {
      expect(isGoogleUrl(url,"reviewUrl")).toBe(false)
    }
  })
  it("denies disabled or unauthorized Vercel routes before network access", async () => {
    for (const mode of ["production","preview"]) {
      const env = { VERCEL_ENV:mode, BLOB_STORE_ID:"store_test", CRON_SECRET:"x".repeat(32), DATAFORSEO_WEBHOOK_SECRET:"y".repeat(32) }
      const api = createVercelReviews({businessName:"Shop",location,publicBaseUrl:"https://example.org",env,
        hooks:{reportError:vi.fn(),revalidate:vi.fn()}})
      const request = new Request("https://example.org")
      expect((await api.refreshGET(request)).status).toBe(mode==="production"?401:503)
      expect((await api.webhookPOST(request)).status).toBe(mode==="production"?401:503)
      if(mode==="preview") expect((await api.displayGET()).status).toBe(503)
    }
  })
  it("never logs arbitrary context or a raw exception", () => {
    const error = vi.fn()
    createConsoleReporter({error,warn:vi.fn(),info:vi.fn()})(new ReviewsError("task_failed","SECRET",{cause:new Error("SECRET")}),
      { locationKey:"shop", url:"?secret=SECRET", nested:{value:"SECRET"} })
    expect(JSON.stringify(error.mock.calls)).not.toContain("SECRET")
  })
})
