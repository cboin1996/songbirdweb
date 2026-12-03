// Timing knobs the e2e specs shorten so they need not wait real minutes. Read
// from window at the point of use rather than at load, because a spec sets them
// after the page is up. Nothing in the app sets them, so the default stands.
export type TestOverride =
  | '__tokenRefreshStaleMs'     // how old the token must be before a proactive refresh
  | '__playerStaleThresholdMs'  // how long the tab must be hidden before a resync
  | '__playerProgressResetSec'  // seconds of real playback that clear the failure budget
  | '__playerWriteLimitMs'      // how long a player write may wait for the server before it is given up
  | '__probeIntervalMs'         // how often an unreachable server is asked whether it is back
  | '__slowRequestMs'            // how long a request may go unanswered before the server is asked something small
  | '__silenceProbeMs'            // how long that small question is waited for
  | '__silenceProbeCapMs'         // the most that small question is ever waited for
  | '__blipResendMs'              // how soon a player save lost to a momentary break is sent again
  | '__prefetchDelayMs'          // how long a song plays before the next one is fetched ahead

export function readTestOverride(name: TestOverride, fallback: number): number {
  if (typeof window === 'undefined') return fallback
  const value = (window as unknown as Record<string, unknown>)[name]
  return typeof value === 'number' ? value : fallback
}
