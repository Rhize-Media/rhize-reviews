import type { ReviewLocation, ReviewSyncMode, ReviewsSnapshot } from "./types.js"

const FULL_DEPTH_FLOOR = 100
const FULL_DEPTH_CEILING = 500
const PENDING_TASK_LIVE_WINDOW_MS = 60 * 60 * 1000
/** Pending-task entries older than this are dropped on the next cron write (lost postbacks). */
export const PENDING_TASK_MAX_AGE_MS = 24 * 60 * 60 * 1000
const DAY_MS = 24 * 60 * 60 * 1000

export function selectTaskRequests(
  snapshot: ReviewsSnapshot | null,
  locations: ReviewLocation[],
  opts: { fullEnabled: boolean; forceFull: boolean; incrementalDepth: number; fullCooldownDays: number; now: Date },
): Array<{ location: ReviewLocation; mode: ReviewSyncMode; depth: number }> {
  const nowMs = opts.now.getTime()
  const cooldownMs = opts.fullCooldownDays * DAY_MS

  const results: Array<{ location: ReviewLocation; mode: ReviewSyncMode; depth: number }> = []

  for (const location of locations) {
    if (snapshot?.metadata.pendingTasks.some(task =>
      task.locationKey === location.key && nowMs - Date.parse(task.createdAt) < PENDING_TASK_LIVE_WINDOW_MS
    )) continue

    const perLocation = snapshot?.metadata.perLocation[location.key]

    const fullLeaseUntilMs = perLocation?.fullLeaseUntil ? Date.parse(perLocation.fullLeaseUntil) : Number.NaN
    const leaseActive = Number.isFinite(fullLeaseUntilMs) && fullLeaseUntilMs > nowMs

    // A paid scan still counts when partial, capped, or running without deletion.
    const attempt = perLocation?.lastFullAttemptAt ?? perLocation?.lastFullReconciledAt
    const lastFull = attempt ? Date.parse(attempt) : Number.NaN
    const cooldownElapsed = !Number.isFinite(lastFull) || nowMs - lastFull >= cooldownMs
    const fullDue = !leaseActive && (opts.forceFull || (opts.fullEnabled && cooldownElapsed))

    if (!fullDue) {
      results.push({ location, mode: "incremental", depth: opts.incrementalDepth })
      continue
    }

    const knownTotal = perLocation?.listing?.count ?? perLocation?.reviewsCount ?? FULL_DEPTH_FLOOR
    const depth = Math.min(Math.max(knownTotal + 25, FULL_DEPTH_FLOOR), FULL_DEPTH_CEILING)
    results.push({ location, mode: "full", depth })
  }

  return results
}
