import type { PlayContext } from './player-store'
import { cacheLibraryData, getCachedData, clearLibraryCache } from './offline-db'
import { writeIfChanged, forgetLastWritten } from './write-if-changed'
import { EVENTS } from './events'
import { readTestOverride } from './test-overrides'
import { isOffline, subscribeOffline } from './offline-signal'
import { createWriteChain } from './queue-writes'
import { normalizeArtworkSize } from './artwork'
import type { LidarrStatus, LidarrReason } from './lidarr'

const isServer = typeof window === 'undefined'
export const BASE_URL = isServer
  ? (process.env.API_BASE_URL ?? 'http://localhost:8000')
  : (process.env.NEXT_PUBLIC_API_BASE_URL ?? '');
export const API_V1 = `${BASE_URL}/v1`;
export const API_V1_PATH = '/v1';
export const DOWNLOAD_URL = `${API_V1}/download`;
export const TAGGING_URL = `${API_V1}/properties`;
export const ITUNES_SEARCH_URL = `${API_V1}/properties/itunes`;

export function isValidUrl(url: string) {
  try {
    return Boolean(new URL(url));
  } catch (e) {
    return false;
  }
}

enum ResponseTypes {
  json,
  bytes,
  blob,
  none,
}

const SKIP_REFRESH_URLS = new Set([
  `${API_V1}/auth/login`,
  `${API_V1}/auth/refresh`,
  `${API_V1}/auth/me`,
])

// What a refresh attempt means for the caller. `rejected`: the API answered 401 or
// 403, and it answers 401 for every dead-session case (missing, expired or
// revoked refresh token, disabled user), so the session is over. `unavailable`:
// no answer, a 5xx or a timeout, so nothing is known about the session and
// giving up on it would be wrong.
export type RefreshResult = 'ok' | 'rejected' | 'unavailable'

let refreshPromise: Promise<RefreshResult> | null = null

// The API's access token lives 15 minutes. Treat it as stale well inside that
// so a proactive refresh has room to complete before anything 401s.
const REFRESH_STALE_MS = 10 * 60 * 1000
// Single-flight means one hung refresh blocks every caller that joins the
// promise, so it must not outlive a few seconds.
const REFRESH_TIMEOUT_MS = 8000
// After a failed refresh the proactive path waits this long before asking
// again, so a dead zone costs one stalled attempt rather than one per song.
const REFRESH_COOLDOWN_MS = 30 * 1000

// Zero means "never refreshed on this page". A page can load with a token
// that has a minute left (the middleware passes any unexpired token through),
// or from the service worker's cache with one that is already dead, so a page
// load says nothing about the token's age: the first caller refreshes.
let lastRefreshAt = 0
let lastFailure: { at: number; result: 'rejected' | 'unavailable' } | null = null

function markTokenFresh() {
  lastRefreshAt = Date.now()
}

function isTokenStale(): boolean {
  return Date.now() - lastRefreshAt >= readTestOverride('__tokenRefreshStaleMs', REFRESH_STALE_MS)
}

// Set when the user logs out. The cookies go before the page navigates away, so
// a stream that was in flight can get its 401 in between, and the sign-in
// redirect that 401 triggers would land on the login page with a ?next= of the
// page being left. Logout is already heading to the login page; stay out of it.
let signingOut = false

export function isSigningOut(): boolean {
  return signingOut
}

// Where the user lands to sign in again. Returns whether it navigated: it does
// not when offline (the login page could not load) or when already on it, and
// a caller that stopped work on the strength of the redirect has to say so
// itself in that case.
export function redirectToLogin(): boolean {
  if (signingOut) return false
  if (window.location.pathname === '/') return false
  // The browser's own word on the connection, not the shared offline signal: what
  // matters is whether the sign-in page can be loaded, which the web server decides,
  // and it can be reachable while the API is not.
  if (!navigator.onLine) return false
  window.location.href = loginRedirectUrl(window.location.pathname, window.location.search)
  return true
}

// The page navigates away the moment this is set, so a toast raised just before
// it is gone before it can be read. The login page reads `expired` and says why.
export function loginRedirectUrl(pathname: string, search: string): string {
  return '/?next=' + encodeURIComponent(pathname + search) + '&expired=1'
}

// AbortSignal.timeout is missing from older browsers and throws synchronously
// there, which would reject the refresh instead of failing it.
function timeoutSignal(ms: number): { signal: AbortSignal; clear: () => void } {
  if (typeof AbortSignal.timeout === 'function') return { signal: AbortSignal.timeout(ms), clear: () => {} }
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), ms)
  return { signal: controller.signal, clear: () => clearTimeout(timer) }
}

async function requestRefresh(): Promise<RefreshResult> {
  const { signal, clear } = timeoutSignal(REFRESH_TIMEOUT_MS)
  let result: RefreshResult
  try {
    const r = await fetch(`${API_V1}/auth/refresh`, { method: 'POST', credentials: 'include', signal })
    result = r.ok ? 'ok' : (r.status === 401 || r.status === 403) ? 'rejected' : 'unavailable'
  } catch {
    result = 'unavailable'
  } finally {
    clear()
  }
  if (result === 'ok') {
    markTokenFresh()
    lastFailure = null
  } else {
    lastFailure = { at: Date.now(), result }
  }
  return result
}

// The reactive path: something just got a 401, so the attempt is always made.
export async function tryRefresh(): Promise<RefreshResult> {
  if (refreshPromise) return refreshPromise
  refreshPromise = requestRefresh().finally(() => { refreshPromise = null })
  return refreshPromise
}

// The proactive path: refresh only when the token is stale, and not again right
// after a failure. Anything but `ok` means a refresh was attempted (now or just
// before) and did not work, so callers can tell "still good" from "tried and
// could not".
export async function ensureFreshToken(): Promise<RefreshResult> {
  if (!isTokenStale()) return 'ok'
  if (!refreshPromise && lastFailure && Date.now() - lastFailure.at < REFRESH_COOLDOWN_MS) {
    return lastFailure.result
  }
  return tryRefresh()
}

export class FetchError extends Error {
  status?: number
  constructor(message: string, status?: number) {
    super(message)
    this.name = 'FetchError'
    this.status = status
  }
}

// The refresh token is gone, or the access token was refused even after a
// refresh. Distinct from any other failure, which condemns only its own request:
// this one means no later request in a batch can succeed either.
export class AuthExpiredError extends Error {
  constructor() {
    super('session expired')
    this.name = 'AuthExpiredError'
  }
}

// A refresh was needed and could not be attempted or answered. Unlike
// AuthExpiredError the session may be fine; the connection is not.
export class RefreshUnavailableError extends Error {
  constructor() {
    super('refresh unavailable')
    this.name = 'RefreshUnavailableError'
  }
}

async function buildFetchOptions(method: string, body?: unknown): Promise<RequestInit> {
  const isServer = typeof window === 'undefined';
  const headers: Record<string, string> = { 'Content-Type': 'application/json' };

  if (isServer) {
    const { cookies } = await import('next/headers');
    const cookieStore = await cookies();
    const cookieHeader = cookieStore.getAll().map(c => `${c.name}=${c.value}`).join('; ');
    if (cookieHeader) headers['Cookie'] = cookieHeader;
  }

  const options: RequestInit = { method, headers };
  if (!isServer) options.credentials = 'include';
  if (body !== undefined) options.body = JSON.stringify(body);
  return options;
}

// The API could not be reached. Offline lasts until the server answers, and in a dead
// zone nothing else may ask it anything (a paused player makes no requests), so
// while the app believes the server is gone it asks on its own: a light request every
// fifteen seconds, stopped once an answer comes back or the browser itself says
// offline (its own `online` event ends that case).
let probeTimer: ReturnType<typeof setInterval> | undefined

function stopProbe() {
  if (probeTimer !== undefined) clearInterval(probeTimer)
  probeTimer = undefined
}

function startProbe() {
  if (probeTimer !== undefined) return
  probeTimer = setInterval(async () => {
    if (!isOffline()) { stopProbe(); return }
    // The browser says it has no network: stop the timer instead of waking every
    // fifteen seconds to do nothing. The browser's online event ends the offline belief by itself (offline-signal), and
    // a request that then fails finds the server gone and starts the probe again.
    if (!navigator.onLine) { stopProbe(); return }
    try {
      const r = await askHealth({ signal: AbortSignal.timeout(SILENCE_PROBE_CAP_MS) })
      if (answeredByServer(r)) window.dispatchEvent(new CustomEvent(EVENTS.serverReachable))
    } catch { /* still unreachable */ }
  }, readTestOverride('__probeIntervalMs', 15000))
}

function markServerUnreachable() {
  if (typeof window === 'undefined') return
  window.dispatchEvent(new CustomEvent(EVENTS.serverUnreachable))
  startProbe()
}

// Any answer the API itself gave shows it is there, whatever it says: a 404 or a 500
// came from the server. A 502 is the proxy saying the API is not, and a copy the
// service worker served from its cache says nothing about the server.
//
// Song downloads skip the /v1 route handler (see next.config.ts), so when the API is
// down the Next rewrite answers a plain-text 500, not the handler's 502. The API's
// own errors are JSON, so a non-JSON 500 on a download is the proxy failing.
function proxyFailed(r: Response, url: string): boolean {
  if (r.status === 502) return true
  return r.status === 500 && DOWNLOAD_FILE_PATH.test(url) && !(r.headers.get('content-type') ?? '').includes('json')
}
function answeredByServer(r: Response, url = ''): boolean {
  return !proxyFailed(r, url) && !r.headers.get('X-SW-Stale')
}
// A song's file: /v1/download/<id>, not the POST that starts a download.
const DOWNLOAD_FILE_PATH = /\/v1\/download\/[^/?]+/

// A connection that dies without being closed (airplane mode switched on, a phone between
// towers) leaves requests hanging until the browser's own timeout, some fifteen seconds,
// while the browser may still report a connection. So a request that has not been answered
// after a moment makes the app ask the server something small, with a short patience of
// its own; if that goes unanswered too, the server is taken as unreachable now.
// Not for song files, which are legitimately long.
//
// A weak signal answers slowly, not never, so this is built not to mistake one for the
// other (it used to: a fixed 1.5s each way flipped the app offline and back with every
// slow request):
// - The health check's patience follows the line the way TCP's retransmission timer
//   does (RFC 6298): smoothed answer time plus four times its variation, from the
//   health check's own answers (a tiny answer, so it measures the line, not payload
//   size), kept between a floor and a cap.
// - It takes two health checks in a row going unanswered, not one: a single stall
//   (a tower handoff, a lost packet resent) is not a dead line. The second is given
//   twice the patience (RFC 6298's backoff), so a line slower than the estimate still
//   gets to answer, and any server answer while they run calls it off.
// A dead line is caught within 2.5s + 3s + 6s at best, 2.5s + 6s + 6s at worst.
//
// A request that fails outright is one strike, not two: the connection broke rather
// than went quiet. But on a phone that is also what a switch between towers or between
// 4G and 5G looks like, a moment's break on a line that is fine, so one health check
// decides (unless the browser itself says offline). A 502 still means unreachable at
// once: the proxy said so.
const SLOW_REQUEST_MS = 2500
const SILENCE_PROBE_MS = 3000
const SILENCE_PROBE_CAP_MS = 6000

// RFC 6298 estimates of the health check's answer time, in ms; 0 until the first answer.
let srtt = 0
let rttvar = 0
function recordHealth(ms: number) {
  if (!srtt) { srtt = ms; rttvar = ms / 2; return }
  rttvar = 0.75 * rttvar + 0.25 * Math.abs(srtt - ms)
  srtt = 0.875 * srtt + 0.125 * ms
}
function probePatience(backoff = 1): number {
  const floor = readTestOverride('__silenceProbeMs', SILENCE_PROBE_MS)
  const cap = Math.max(floor, readTestOverride('__silenceProbeCapMs', SILENCE_PROBE_CAP_MS))
  return Math.min(cap, Math.max(floor, srtt + 4 * rttvar) * backoff)
}

// How many answers the server has given: one arriving while the health checks run
// shows the line is alive, whatever the checks say.
let serverAnswers = 0

// The health check, timed: an answer from the server itself feeds the estimates.
async function askHealth(init: RequestInit): Promise<Response> {
  const sentAt = Date.now()
  const r = await fetch(`${API_V1}/health`, { cache: 'no-store', ...init })
  if (answeredByServer(r)) recordHealth(Date.now() - sentAt)
  return r
}

function probeServer(backoff = 1): Promise<boolean> {
  return askHealth({ signal: AbortSignal.timeout(probePatience(backoff)) })
    .then(r => answeredByServer(r))
    .catch(() => false)
}

// Whether the line is dead: two health checks in a row unanswered. One question at a
// time, shared: slow requests that pile up behind a dead line ask once between them.
let silenceCheck: Promise<boolean> | null = null
function lineIsDead(): Promise<boolean> {
  silenceCheck ??= (async () => {
    const answersBefore = serverAnswers
    const answeredSince = () => serverAnswers > answersBefore
    if (await probeServer() || answeredSince()) return false
    if (await probeServer(2) || answeredSince()) return false
    return true
  })().finally(() => { silenceCheck = null })
  return silenceCheck
}

// A request failed outright. Unreachable if the browser says offline, or the health
// check goes unanswered too; otherwise it was a blip, and a player save it lost is sent
// again shortly (the offline-to-online turn that would resend it never happened).
let failureCheck: Promise<void> | null = null
let blipResend: ReturnType<typeof setTimeout> | undefined
function requestFailed() {
  if (typeof window === 'undefined') return
  if (!navigator.onLine) { markServerUnreachable(); return }
  const answersBefore = serverAnswers
  failureCheck ??= probeServer().then(answered => {
    if (answered || serverAnswers > answersBefore) {
      blipResend ??= setTimeout(() => {
        blipResend = undefined
        playerWrites.resendIfFailed()
      }, readTestOverride('__blipResendMs', BLIP_RESEND_MS))
      return
    }
    markServerUnreachable()
  }).finally(() => { failureCheck = null })
}
const BLIP_RESEND_MS = 3000

function watchForSilence(url: string): () => void {
  if (typeof window === 'undefined' || DOWNLOAD_FILE_PATH.test(url) || url.includes('/v1/health')) return () => {}
  let settled = false
  const timer = setTimeout(async () => {
    if (isOffline()) return
    const dead = await lineIsDead()
    // The request itself was answered while the checks ran: the server is there.
    if (!dead || settled) return
    markServerUnreachable()
  }, readTestOverride('__slowRequestMs', SLOW_REQUEST_MS))
  return () => { settled = true; clearTimeout(timer) }
}

// One request, and what it says about the server: no answer or a 502 means it cannot
// be reached, any other answer from the server itself means it can. Throws a
// FetchError with status 0 for the first.
async function sendRequest(args: { url: string; method: string; signal?: AbortSignal }, options: RequestInit): Promise<Response> {
  let response: Response;
  const stopWatch = watchForSilence(args.url)
  try {
    response = await fetch(args.url, options);
  } catch {
    stopWatch()
    // The caller gave up waiting: a slow answer is not an unreachable server.
    if (args.signal?.aborted) throw new FetchError(`gave up waiting: ${args.method} ${args.url}`, 0);
    requestFailed();
    throw new FetchError(`server unavailable: ${args.method} ${args.url}`, 0);
  }
  stopWatch()
  if (proxyFailed(response, args.url)) {
    markServerUnreachable();
    throw new FetchError(`server unavailable: ${args.method} ${args.url}`, 0);
  }
  if (typeof window !== 'undefined' && answeredByServer(response, args.url)) {
    serverAnswers += 1
    window.dispatchEvent(new CustomEvent(EVENTS.serverReachable))
  }
  return response;
}

async function fetchData<T>(args: {
  url: string;
  method: string;
  body?: unknown;
  rawBody?: BodyInit;
  responseType?: ResponseTypes;
  silentStatuses?: number[];
  // The service worker answers a failed GET with its cached copy, marked stale.
  // A caller that would act on the content as current, rather than show it
  // because nothing better exists, asks for no answer instead.
  rejectSwStale?: boolean;
  // Called when the answer came from the service worker's cache, for a caller
  // that wants the stale copy but needs to know it is one.
  onSwStale?: () => void;
  // Ends the request when aborted, for a caller that gives up waiting.
  signal?: AbortSignal;
  // Lets the request finish after the page is closed or hidden.
  keepalive?: boolean;
}): Promise<T | undefined> {
  const responseType = args.responseType ?? ResponseTypes.json;
  let options: RequestInit;
  if (args.rawBody) {
    const isServer = typeof window === 'undefined';
    options = { method: args.method, body: args.rawBody };
    if (!isServer) options.credentials = 'include';
  } else {
    options = await buildFetchOptions(args.method, args.body);
  }
  if (args.signal) options.signal = args.signal;
  if (args.keepalive) options.keepalive = true;
  const response = await sendRequest(args, options);
  if (response.ok && args.rejectSwStale && response.headers.get('X-SW-Stale')) return undefined
  if (response.ok && args.onSwStale && response.headers.get('X-SW-Stale')) args.onSwStale()
  if (!response.ok) {
    const silent = args.silentStatuses ?? []
    if (response.status === 401 && typeof window !== 'undefined' && !SKIP_REFRESH_URLS.has(args.url)) {
      const refreshed = await tryRefresh()
      if (refreshed === 'ok') {
        let retryOptions: RequestInit;
        if (args.rawBody) {
          retryOptions = { method: args.method, body: args.rawBody };
          retryOptions.credentials = 'include';
        } else {
          retryOptions = await buildFetchOptions(args.method, args.body)
        }
        if (args.signal) retryOptions.signal = args.signal;
        if (args.keepalive) retryOptions.keepalive = true;
        // The same handling as the first attempt: a retry the network drops is an
        // unreachable server, not a raw error, and a copy the service worker
        // answers with is still only a copy.
        const retryResponse = await sendRequest(args, retryOptions)
        if (retryResponse.ok && args.rejectSwStale && retryResponse.headers.get('X-SW-Stale')) return undefined
        if (retryResponse.ok && args.onSwStale && retryResponse.headers.get('X-SW-Stale')) args.onSwStale()
        if (retryResponse.ok) {
          if (responseType === ResponseTypes.json) {
            try {
              return await retryResponse.json() as T;
            } catch {
              throw new FetchError(`server returned invalid response for ${args.method} ${args.url}`, retryResponse.status);
            }
          }
          if (responseType === ResponseTypes.bytes) return await retryResponse.bytes() as T;
          if (responseType === ResponseTypes.blob) return await retryResponse.blob() as T;
          return undefined;
        }
        throw new FetchError(`${retryResponse.status} ${args.method} ${args.url}`, retryResponse.status)
      }
      if (refreshed === 'unavailable') {
        // The session may be fine; only the refresh could not be answered, so
        // this is a connection failure like any other, not a reason to sign out.
        markServerUnreachable()
        throw new FetchError(`server unavailable: ${args.method} ${args.url}`, 0)
      }
      redirectToLogin()
      return undefined;
    }
    if (response.status === 401) return undefined;
    if (silent.includes(response.status)) return undefined;
    throw new FetchError(`${response.status} ${args.method} ${args.url}`, response.status);
  }
  if (responseType === ResponseTypes.json) {
    try {
      return await response.json() as T;
    } catch {
      throw new FetchError(`server returned invalid response for ${args.method} ${args.url}`, response.status);
    }
  }
  if (responseType === ResponseTypes.bytes) return response.bytes() as T;
  if (responseType === ResponseTypes.blob) return response.blob() as T;
}

export interface CurrentUser {
  id?: string;
  username: string;
  role: string;
}

export async function fetchCurrentUser(): Promise<CurrentUser | undefined> {
  return fetchData<CurrentUser>({ url: `${API_V1}/auth/me`, method: 'GET' })
}

export async function login(username: string, password: string): Promise<CurrentUser | 401 | 'error'> {
  try {
    const response = await fetch(`${API_V1}/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ username, password }),
      credentials: 'include',
    });
    if (response.status === 401) return 401;
    if (!response.ok) return 'error';
    markTokenFresh();
    return await response.json();
  } catch {
    return 'error';
  }
}

export async function logout(): Promise<void> {
  signingOut = true
  try {
    await fetch(`${API_V1}/auth/logout`, {
      method: 'POST',
      credentials: 'include',
    });
  } catch (error) {
    console.error("Logout error:", error);
  } finally {
    await forgetSignedInData()
  }
}

// What this device keeps of the account that is leaving, apart from the songs the user
// saved to it: the player's last state, the library lists, and the service worker's
// copies of API answers. Left behind, the next person to sign in on a shared device
// would be offered the previous one's queue and library. The saved songs stay until
// the user removes them (settings), as does the list of which songs those are.
async function forgetSignedInData(): Promise<void> {
  try { localStorage.removeItem('playerState') } catch { /* storage unavailable */ }
  try { await clearLibraryCache() } catch { /* nothing to clear */ }
  forgetLastWritten()
  try {
    if (typeof caches !== 'undefined') {
      for (const name of await caches.keys()) {
        if (name.startsWith('songbird-api-')) await caches.delete(name)
      }
    }
  } catch { /* nothing to clear */ }
}

export interface LibraryEntry {
  song_id: string
  added_at: string
  last_position: number
  last_played_at: string | null
}

export async function fetchLibrary(): Promise<LibraryEntry[]> {
  return await fetchData<LibraryEntry[]>({ url: `${API_V1}/library`, method: 'GET' }) ?? []
}

export interface PlayableSong {
  uuid: string
  properties: Properties
  last_position?: number
  last_played_at?: string | null
  artwork_cached?: boolean
  artwork_updated_at?: number | null
  source?: { label: string; href: string; id: string } | null
}

export interface LibrarySong {
  uuid: string
  url: string
  properties: Properties | null
  artwork_cached: boolean
  artwork_updated_at?: number | null
  parent_song_id: string | null
  root_song_id: string | null
  owner_id: string | null
  source?: string | null
  /** Absent in a list stored before the server had albums; null when the song has no album name. */
  album_id?: string | null
  album?: AlbumSummary | null
  added_at: string
  last_position: number
  last_played_at: string | null
}

export interface AlbumSummary {
  id: string
  name: string
  artist: string
  track_count: number | null
}

export interface DraftSummary {
  song_id: string
  properties: Properties | null
  artwork_cached: boolean
  updated_at: string
}

export interface DraftWithMeta {
  params: EditParams
  updated_at: string
}

export async function fetchDrafts(): Promise<DraftSummary[]> {
  return await fetchData<DraftSummary[]>({ url: `${API_V1}/edit/drafts`, method: 'GET' }) ?? []
}


// The library is written to the device only when it differs from what this session
// last wrote; rewriting a 1000-song list on every refetch is wasted work.
function cacheLibraryDataIfChanged(key: string, data: unknown) {
  void writeIfChanged(key, data, cacheLibraryData)
}

export async function fetchLibrarySongs(): Promise<LibrarySong[]> {
  try {
    const result = await fetchData<LibrarySong[]>({ url: `${API_V1}/songs/library`, method: 'GET' })
    if (result !== undefined) {
      if (typeof window !== 'undefined') cacheLibraryDataIfChanged('library-songs', result)
      return result
    }
    return []
  } catch (error) {
    if (error instanceof FetchError && error.status === 0) {
      return await getCachedData<LibrarySong[]>('library-songs') ?? []
    }
    throw error
  }
}

// The library as the player's launch needs it. A server that answers with an error
// (503, 504 from the proxy) must not skip the restore of the player: the page shows
// the error, the launch carries on with the copy kept from the last good answer.
export async function fetchLibrarySongsAtLaunch(): Promise<LibrarySong[]> {
  try {
    return await fetchLibrarySongs()
  } catch {
    return await getCachedLibrarySongs()
  }
}

/** The library as the device last kept it, or empty. */
export async function getCachedLibrarySongs(): Promise<LibrarySong[]> {
  return await getCachedData<LibrarySong[]>('library-songs') ?? []
}

export async function fetchSongById(id: string): Promise<PlayableSong | undefined> {
  const raw = await fetchData<SongLike>({ url: `${API_V1}/songs/${id}`, method: 'GET', silentStatuses: [404] })
  return raw ? toPlayableSong(raw) : undefined
}

export async function fetchAllSongs(): Promise<LibrarySong[]> {
  return await fetchData<LibrarySong[]>({ url: `${API_V1}/songs`, method: 'GET' }) ?? []
}

export type ExploreWindow = 'day' | 'week' | 'all'

export interface SongWithCount {
  uuid: string
  properties: Properties | null
  count: number
  source?: string | null
  artwork_cached?: boolean
  artwork_updated_at?: number | null
}

export interface RecentlyPlayedSong {
  uuid: string
  properties: Properties | null
  last_played_at: string
  artwork_cached?: boolean
  artwork_updated_at?: number | null
}

export interface RecentlySavedSong {
  uuid: string
  properties: Properties | null
  added_at: string
  artwork_cached?: boolean
  artwork_updated_at?: number | null
}

export interface ExploreData {
  most_played: SongWithCount[]
  most_downloaded: SongWithCount[]
  most_libraryed: SongWithCount[]
  recently_added: { uuid: string; url: string; properties: Properties | null; added_at: string; source?: string | null; artwork_cached?: boolean; artwork_updated_at?: number | null }[]
  your_most_played: SongWithCount[]
  your_most_downloaded: SongWithCount[]
  your_recently_saved: RecentlySavedSong[]
  your_recently_played: RecentlyPlayedSong[]
}

export async function fetchExplore(window: ExploreWindow = 'week'): Promise<ExploreData | undefined> {
  return fetchData<ExploreData>({ url: `${API_V1}/songs/explore?window=${window}`, method: 'GET' })
}

export async function recordPlay(songId: string): Promise<void> {
  await fetchData({ url: `${API_V1}/songs/${songId}/play`, method: 'POST', responseType: ResponseTypes.none })
}

export async function addToLibrary(songId: string): Promise<void> {
  await fetchData<LibraryEntry>({ url: `${API_V1}/library/${songId}`, method: 'POST' })
}

export async function restoreSong(songId: string, target: string): Promise<void> {
  await fetchData({ url: `${API_V1}/library/${songId}/restore`, method: 'POST', body: { target }, responseType: ResponseTypes.none })
}

export async function removeFromLibrary(songId: string): Promise<void> {
  await fetchData({ url: `${API_V1}/library/${songId}`, method: 'DELETE', responseType: ResponseTypes.none })
}

export async function bulkRemoveFromLibrary(songIds: string[]): Promise<void> {
  await fetchData({ url: `${API_V1}/library/bulk`, method: 'DELETE', body: { song_ids: songIds }, responseType: ResponseTypes.none })
}

export interface DownloadedSong {
  songId?: string;
  properties: Properties;
  artworkCached?: boolean;
  artworkUpdatedAt?: number | null;
  parentSongId?: string | null;
  rootSongId?: string | null;
  source?: string | null;
  owner_id?: string | null;
}

type SongLike = {
  uuid?: string
  songId?: string
  properties?: Properties | null
  artwork_cached?: boolean
  artworkCached?: boolean
  artwork_updated_at?: number | null
  artworkUpdatedAt?: number | null
  source?: string | null
  owner_id?: string | null
  parent_song_id?: string | null
  parentSongId?: string | null
  root_song_id?: string | null
  rootSongId?: string | null
  last_position?: number
  last_played_at?: string | null
}

export function toSongCard(raw: SongLike): DownloadedSong {
  return {
    songId: raw.uuid ?? raw.songId,
    properties: raw.properties!,
    artworkCached: raw.artwork_cached ?? raw.artworkCached,
    artworkUpdatedAt: raw.artwork_updated_at ?? raw.artworkUpdatedAt,
    source: raw.source,
    owner_id: raw.owner_id,
    parentSongId: raw.parent_song_id ?? raw.parentSongId,
    rootSongId: raw.root_song_id ?? raw.rootSongId,
  }
}

export function toPlayableSong(raw: SongLike, source?: { label: string; href: string; id: string } | null): PlayableSong {
  return {
    uuid: (raw.uuid ?? raw.songId)!,
    properties: raw.properties!,
    artwork_cached: raw.artwork_cached ?? raw.artworkCached,
    artwork_updated_at: raw.artwork_updated_at ?? raw.artworkUpdatedAt,
    last_position: raw.last_position,
    last_played_at: raw.last_played_at,
    source: source ?? null,
  }
}

export function artworkUrl(url: string, size: number): string {
  const px = normalizeArtworkSize(size)
  return url.replace(/\d+x\d+bb/, `${px}x${px}bb`)
}

/** The song's own art, at a URL that carries its `artwork_updated_at` (0 for the original), so replaced art is a new URL everywhere. */
export function songArtworkUrl(songId: string | undefined, artworkCached: boolean | undefined, artworkUrl100: string | undefined, size: number, version?: number | null): string | null {
  if (songId && artworkCached) {
    const sizeParam = size <= 300 ? 'thumb' : 'full'
    return `${API_V1_PATH}/songs/${songId}/artwork/${sizeParam}/${version ?? 0}`
  }
  return artworkUrl100 ? artworkUrl(artworkUrl100, size) : null
}

/** The art of a library/queue song at a size: its own versioned art, else the iTunes url. */
export function songArt(song: { uuid?: string; artwork_cached?: boolean; artwork_updated_at?: number | null; properties?: { artworkUrl100?: string } } | null | undefined, size: number): string | null {
  return songArtworkUrl(song?.uuid, song?.artwork_cached, song?.properties?.artworkUrl100, size, song?.artwork_updated_at)
}

export interface Properties {
  trackName: string;
  artistName: string;
  collectionName: string;
  artworkUrl100: string;
  primaryGenreName: string;
  trackNumber: number;
  trackCount: number;
  collectionId: string;
  collectionArtistName?: string;
  discNumber: number;
  discCount: number;
  releaseDate: string;
  releaseDateKey: string;
}

export interface AlbumProps {
    artistName: string,
    collectionName: string,
    trackCount: number,
    collectionId: number
}

interface DownloadedSongIds {
  song_ids: string[];
  cached: boolean;
  properties?: Properties | null;
  artwork_cached?: boolean;
  artwork_updated_at?: number | null;
}

// Every download asks for m4a, the higher quality of the two. The API still takes mp3.
export const DOWNLOAD_FORMAT: AudioFormat = 'm4a'

export async function downloadSongViaUrl(
  url: string,
  embedThumbnail: boolean = false,
  fileFormat: AudioFormat = DOWNLOAD_FORMAT,
): Promise<DownloadedSongIds | undefined> {
  return fetchData<DownloadedSongIds>({
    url: DOWNLOAD_URL,
    method: "POST",
    body: { url, embed_thumbnail: embedThumbnail, file_format: fileFormat },
  });
}

export async function fetchSong(id: string): Promise<Blob | undefined> {
  return fetchData<Blob>({
    url: `${DOWNLOAD_URL}/${id}`,
    method: "GET",
    responseType: ResponseTypes.blob,
  });
}

export async function downloadSongToFile(songId: string, trackName: string, artistName: string): Promise<void> {
  const blob = await fetchSong(songId)
  if (!blob) throw new FetchError('failed to fetch song file')
  const ext = blob.type === 'audio/mp4' ? 'm4a' : 'mp3'
  const url = window.URL.createObjectURL(blob)
  const link = document.createElement('a')
  link.href = url
  link.download = `${trackName} - ${artistName}.${ext}`
  document.body.appendChild(link)
  link.click()
  document.body.removeChild(link)
  window.URL.revokeObjectURL(url)
}

export async function fetchPropertiesFromItunes(
  query: string,
  lookup: boolean = false,
  limit: number = 10
): Promise<DownloadedSong[] | undefined> {
  const params = new URLSearchParams({ query, lookup: lookup.toString(), limit: limit.toString() });
  const result = await fetchData<Properties[]>({
    url: `${ITUNES_SEARCH_URL}?${params.toString()}`,
    method: "GET",
  });
  if (result === undefined) return undefined;
  return result.map(properties => ({ properties }));
}

export async function fetchAlbumFromItunes(
  query: string,
  lookup: boolean = false,
  limit: number = 10,
): Promise<AlbumProps[] | undefined> {
  const params = new URLSearchParams({ query, lookup: lookup.toString(), mode: "album", limit: String(limit) });
  return fetchData<AlbumProps[]>({
    url: `${ITUNES_SEARCH_URL}?${params.toString()}`,
    method: "GET",
  });
}

export interface IndexedProperties {
  /** The album the song is on, if it has one. */
  album_id?: string | null;
  uuid: string;
  properties: Properties;
  file_path: string;
  url: string;
  owner_id: string | null;
  source: string | null;
  artwork_cached: boolean;
  artwork_updated_at?: number | null;
}

export async function fetchPropertiesFromIndex(
  query: string,
  limit: number = 50,
): Promise<DownloadedSong[] | undefined> {
  const params = new URLSearchParams({ query, limit: String(limit) });
  const result = await fetchData<IndexedProperties[]>({
    url: `${TAGGING_URL}?${params.toString()}`,
    method: "GET",
  });
  if (result === undefined) return undefined;
  return result.map(song => ({ songId: song.uuid, properties: song.properties, owner_id: song.owner_id, source: song.source, artworkCached: song.artwork_cached, artworkUpdatedAt: song.artwork_updated_at }));
}

/** A page of the songs you can see that match, as the editor's artwork and details search lists them. */
export async function searchSongbird(query: string, limit: number, offset = 0): Promise<IndexedProperties[]> {
  const params = new URLSearchParams({ query, limit: String(limit) });
  if (offset) params.set('offset', String(offset));
  return await fetchData<IndexedProperties[]>({ url: `${TAGGING_URL}?${params}`, method: "GET" }) ?? [];
}

export type SuggestField = 'artistName' | 'primaryGenreName';
export interface Suggestion { value: string; count: number }

/** Values of a field already used by songs you can see, most used first. */
export async function fetchSuggestions(field: SuggestField, query: string, signal?: AbortSignal): Promise<Suggestion[]> {
  const params = new URLSearchParams({ field, query });
  return await fetchData<Suggestion[]>({ url: `${API_V1}/properties/suggestions?${params}`, method: "GET", signal }) ?? [];
}

interface TaggingResponse {
  song_id: string;
}

export interface UserInfo {
  id: string
  username: string
  email: string
  role: string
  is_active: boolean
  created_at: string
}

export interface UsersPage {
  total: number
  users: UserInfo[]
}

export async function fetchUsers(query = '', limit = 20, offset = 0): Promise<UsersPage> {
  const params = new URLSearchParams({ limit: String(limit), offset: String(offset) })
  if (query) params.set('query', query)
  return await fetchData<UsersPage>({ url: `${API_V1}/admin/users?${params}`, method: 'GET' }) ?? { total: 0, users: [] }
}

export async function updateUser(id: string, body: { role?: string; is_active?: boolean }): Promise<UserInfo> {
  const result = await fetchData<UserInfo>({ url: `${API_V1}/admin/users/${id}`, method: 'PATCH', body })
  if (!result) throw new FetchError('failed to update user')
  return result
}

export async function deleteUser(id: string, password: string): Promise<void> {
  await fetchData({ url: `${API_V1}/admin/users/${id}`, method: 'DELETE', body: { password }, responseType: ResponseTypes.none })
}

export interface AdminImportJob {
  job_id: string
  user_id: string
  username: string
  status: string
  song_id: string | null
  track_name: string | null
  error: string | null
  duplicate_of: string | null
  filename: string | null
  created_at: string | null
}

export interface AdminImportJobsPage {
  total: number
  jobs: AdminImportJob[]
  status_counts?: Record<string, number>
}

export async function fetchAdminImports(query = '', limit = 20, offset = 0): Promise<AdminImportJobsPage> {
  const params = new URLSearchParams({ limit: String(limit), offset: String(offset) })
  if (query) params.set('query', query)
  return await fetchData<AdminImportJobsPage>({ url: `${API_V1}/admin/imports?${params}`, method: 'GET' }) ?? { total: 0, jobs: [] }
}

export interface EditJobSummary {
  job_id: string
  source_song_id: string
  user_id: string
  username: string
  status: string
  result_song_id: string | null
  error: string | null
  created_at: string
  updated_at: string
}

export interface DayActivity {
  date: string
  plays: number
  downloads: number
}

export interface TopSong {
  song_id: string
  title: string | null
  artist: string | null
  count: number
}

export interface PerUser {
  user_id: string
  username: string
  song_count: number
  play_count: number
  download_count: number
  last_active: string | null
}

export interface AdminStats {
  song_count: number
  user_count: number
  disk_bytes: number
  disk_total: number
  disk_free: number
  edit_job_count: number
  failed_job_count: number
  error_log_count: number
  active_share_tokens: number
  import_count: number
  import_failed_count: number
  import_duplicate_count: number
  recent_jobs: EditJobSummary[]
  plays_by_day: DayActivity[]
  top_songs: TopSong[]
  per_user: PerUser[]
}

export async function fetchAdminStats(): Promise<AdminStats | undefined> {
  return fetchData<AdminStats>({ url: `${API_V1}/admin/stats`, method: 'GET' })
}

export interface EditJobsPage {
  total: number
  jobs: EditJobSummary[]
  status_counts?: Record<string, number>
}

export async function fetchAdminEditJobs(query = '', limit = 20, offset = 0): Promise<EditJobsPage> {
  const params = new URLSearchParams({ limit: String(limit), offset: String(offset) })
  if (query) params.set('query', query)
  return await fetchData<EditJobsPage>({ url: `${API_V1}/admin/edit-jobs?${params}`, method: 'GET' }) ?? { total: 0, jobs: [] }
}

export interface ErrorLogEntry {
  id: string
  timestamp: string
  level: string
  path: string | null
  method: string | null
  status_code: number | null
  message: string
  detail: string | null
  user_id: string | null
}

export interface ErrorsPage {
  total: number
  errors: ErrorLogEntry[]
  source_counts?: Record<string, number>
}

export async function fetchAdminErrors(query = '', limit = 50, offset = 0): Promise<ErrorsPage> {
  const params = new URLSearchParams({ limit: String(limit), offset: String(offset) })
  if (query) params.set('query', query)
  return await fetchData<ErrorsPage>({ url: `${API_V1}/admin/errors?${params}`, method: 'GET' }) ?? { total: 0, errors: [] }
}

export interface PlayerState {
  shuffle: boolean
  repeat: 'off' | 'one' | 'all'
  queue: string[]
  queue_index: number
  shuffle_order?: number[] | null
  play_context?: string | null
  shuffle_seed?: number | null
  shuffle_position?: number
  manual_next?: string[]
  current_song_uuid?: string | null
  queue_sources?: Record<string, { id: string; label: string; href: string }>
  updated_at?: string | null
}

export type LocalPlayerState = PlayerState & { saved_at?: string }

// This device's own copy of the player, written on every save. Read back only if it
// has the shape a restore depends on: a copy that parses but has no queue (a partial
// write, an older format) would otherwise beat a good server copy and restore nothing.
export function readLocalPlayerState(): LocalPlayerState | undefined {
  try {
    const raw = localStorage.getItem('playerState')
    if (!raw) return undefined
    const parsed = JSON.parse(raw)
    if (!parsed || typeof parsed !== 'object' || !Array.isArray(parsed.queue)) return undefined
    return parsed as LocalPlayerState
  } catch {
    return undefined
  }
}

// `current` is for a caller that means to apply the state to a live player: it
// gets nothing rather than the service worker's cached copy, which is older than
// anything the user has done since the connection dropped.
export async function fetchPlayerState(opts: { current?: boolean } = {}): Promise<PlayerState | undefined> {
  return fetchData<PlayerState>({ url: `${API_V1}/player/state`, method: 'GET', rejectSwStale: opts.current })
}

// For the launch, which has a local copy to prefer: the state, and whether the
// service worker answered from its cache instead of the server.
export async function fetchPlayerStateAtLaunch(): Promise<{ state: PlayerState; stale: boolean } | undefined> {
  let stale = false
  const state = await fetchData<PlayerState>({ url: `${API_V1}/player/state`, method: 'GET', onSwStale: () => { stale = true } })
  return state ? { state, stale } : undefined
}

// A write that waits behind a slow one is not timed until its turn comes.
const playerWrites = createWriteChain<PlayerState>(() => readTestOverride('__playerWriteLimitMs', 15000), (state, signal) =>
  fetchData({ url: `${API_V1}/player/state`, method: 'PUT', body: state, responseType: ResponseTypes.none, signal }).then(() => {}))

// A save that failed because the server was gone is sent again the moment it is back:
// nothing else would send it until the user changed something.
if (typeof window !== 'undefined') {
  let wasOffline = isOffline()
  subscribeOffline(() => {
    const now = isOffline()
    if (wasOffline && !now) playerWrites.resendIfFailed()
    wasOffline = now
  })
}

// `build` runs when the save is sent, so it carries what the player holds then, not
// what it held when the save was asked for.
export function savePlayerState(build: () => PlayerState): Promise<void> {
  return playerWrites.enqueueState(build)
}

// The server has not yet heard everything the user has done.
export function playerWritesPending(): boolean {
  return playerWrites.pending()
}

// A queue change, sent through the same chain as the whole-state save so the server
// hears them in the order the user made them.
function queueWrite(url: string, method: string, body?: unknown): Promise<void> {
  return playerWrites.enqueue(signal => fetchData({ url, method, body, responseType: ResponseTypes.none, signal }).then(() => {}))
}

export function queueInsert(songId: string, position?: number, source?: QueueSource): Promise<void> {
  return queueWrite(`${API_V1}/player/queue`, 'POST', { song_id: songId, position: position ?? null, source: source ?? null })
}

type QueueSource = PlayContext

// Play next / play last for many songs in one request, so none are lost.
export function queueBulkInsert(songs: { uuid: string; source?: QueueSource | null }[], position: 'next' | 'last'): Promise<void> {
  const sources: Record<string, QueueSource> = {}
  for (const song of songs) if (song.source) sources[song.uuid] = song.source
  return queueWrite(`${API_V1}/player/queue/bulk`, 'POST', { song_ids: songs.map(s => s.uuid), position, sources })
}

export function queueRemove(songId: string): Promise<void> {
  return queueWrite(`${API_V1}/player/queue/${songId}`, 'DELETE')
}

export function queueReorder(fromPosition: number, toPosition: number): Promise<void> {
  return queueWrite(`${API_V1}/player/queue/reorder`, 'PUT', { from_position: fromPosition, to_position: toPosition })
}

export async function updatePosition(songId: string, position: number, opts: { keepalive?: boolean } = {}): Promise<void> {
  await fetchData({ url: `${API_V1}/library/${songId}/position`, method: 'PATCH', body: { position }, responseType: ResponseTypes.none, keepalive: opts.keepalive })
}

export async function registerUser(username: string, email: string, password: string): Promise<UserInfo> {
  const result = await fetchData<UserInfo>({ url: `${API_V1}/auth/register`, method: 'POST', body: { username, email, password } })
  if (!result) throw new FetchError('failed to register user')
  return result
}

export interface VersionInfo {
  api_version: string
  core_version: string
}

export async function fetchVersion(): Promise<VersionInfo | undefined> {
  return fetchData<VersionInfo>({ url: `${API_V1}/version`, method: 'GET' })
}

export interface ShareToken {
  token: string
  expires_at: string
}

export interface SharedSong {
  song_id: string
  properties: Properties | null
  artwork_updated_at?: number | null
  artwork_cached?: boolean
}

/** A song link (kind "song": song_id, properties) or an album / playlist link (name, songs). */
export interface ShareInfo {
  token: string
  expires_at: string
  kind?: 'song' | 'album' | 'playlist'
  song_id: string | null
  properties: Properties | null
  artwork_updated_at?: number | null
  artwork_cached?: boolean
  name?: string | null
  artist?: string | null
  songs?: SharedSong[] | null
}

/** Signed in: a collection link's public songs into your library. Returns how many were new. */
export async function addSharedToLibrary(token: string): Promise<number> {
  const result = await fetchData<{ added: number }>({ url: `${API_V1}/share/${token}/library`, method: 'POST' })
  if (!result) throw new FetchError('failed to add to library')
  return result.added
}

/** Signed in: copy a playlist link into a playlist of your own (and its songs into your library). */
export async function saveSharedPlaylist(token: string): Promise<{ id: string; name: string }> {
  const result = await fetchData<{ id: string; name: string }>({ url: `${API_V1}/share/${token}/playlist`, method: 'POST' })
  if (!result) throw new FetchError('failed to save the playlist')
  return result
}

export type ShareCollectionKind = 'album' | 'playlist'

/** A 1-day link to an album (anyone who can see it) or a playlist (its owner). 409: no public songs. */
export async function createCollectionShareToken(kind: ShareCollectionKind, id: string): Promise<ShareToken> {
  const result = await fetchData<ShareToken>({ url: `${API_V1}/share/${kind}s/${encodeURIComponent(id)}`, method: 'POST', silentStatuses: [409] })
  if (!result) throw new FetchError('failed to create share token')
  return result
}

export async function createShareToken(songId: string): Promise<ShareToken> {
  const result = await fetchData<ShareToken>({ url: `${API_V1}/share/songs/${songId}`, method: 'POST' })
  if (!result) throw new FetchError('failed to create share token')
  return result
}

export async function fetchShareInfo(token: string): Promise<ShareInfo | undefined> {
  // 404: no such link; 410: expired, or a collection with nothing left to share.
  return fetchData<ShareInfo>({ url: `${API_V1}/share/${token}/info`, method: 'GET', silentStatuses: [404, 410] })
}

export interface ImportJobResult {
  job_id: string
  status: string
  song_id?: string
  track_name?: string
  error?: string
  duplicate_of?: string
  filename?: string
  created_at?: string
}

export async function startImport(file: File, asOriginal = false): Promise<ImportJobResult> {
  const formData = new FormData()
  formData.append('file', file)
  const url = asOriginal ? `${API_V1}/import?as_original=true` : `${API_V1}/import`
  const result = await fetchData<ImportJobResult>({ url, method: 'POST', rawBody: formData })
  if (!result) throw new FetchError('failed to start import')
  return result
}

export interface ImportJobsPage {
  total: number
  jobs: ImportJobResult[]
  status_counts?: Record<string, number>
}

export async function listImportJobs(query = '', limit = 20, offset = 0): Promise<ImportJobsPage> {
  const params = new URLSearchParams({ limit: String(limit), offset: String(offset) })
  if (query) params.set('query', query)
  return await fetchData<ImportJobsPage>({ url: `${API_V1}/import?${params}`, method: 'GET' }) ?? { total: 0, jobs: [], status_counts: {} }
}

export async function pollImportJob(jobId: string): Promise<ImportJobResult | undefined> {
  return fetchData<ImportJobResult>({ url: `${API_V1}/import/${jobId}`, method: 'GET', silentStatuses: [404] })
}

export async function changePassword(currentPassword: string, newPassword: string): Promise<void> {
  await fetchData({ url: `${API_V1}/auth/password`, method: 'PATCH', body: { current_password: currentPassword, new_password: newPassword }, responseType: ResponseTypes.none })
}

export async function tagSong(
  songId: string,
  properties: Properties,
  asOriginal = false,
): Promise<TaggingResponse | undefined> {
  return fetchData<TaggingResponse>({
    url: `${TAGGING_URL}`,
    method: "PUT",
    body: { properties, song_id: songId, as_original: asOriginal },
  });
}

export interface Cut {
  id?: string  // client-side only, stripped before API calls
  start: number
  end: number
  fade_in: number
  fade_out: number
}

export interface FadeEdit {
  id?: string  // client-side only
  start: number
  end: number
  type: 'in' | 'out'
}

export interface EditParams {
  trim_start: number
  trim_end: number | null
  volume: number
  fades: FadeEdit[]
  speed: number
  normalize: boolean
  cuts: Cut[]
  properties_overrides?: Properties | null
  /** The editor's album pick; the server writes the three album tags from it. */
  album?: AlbumChoice | null
  /** New art for the saved song; absent keeps the art it has. */
  artwork?: ArtworkChoice | null
}

/** An https image address, a songbird song whose art to copy, or an upload waiting in staging. */
export interface ArtworkChoice {
  source: 'url' | 'song' | 'staged'
  value: string
}

/** Where an upload waiting in staging is shown from; only its owner may. */
export function stagedArtworkUrl(id: string): string {
  return `${API_V1_PATH}/edit/staged-artwork/${id}`
}

/** Uploads an image to staging. No song changes until a save uses it. */
export async function stageArtwork(file: File): Promise<{ id: string } | undefined> {
  const formData = new FormData()
  formData.append('file', file)
  return fetchData<{ id: string }>({ url: `${API_V1}/edit/staged-artwork`, method: 'POST', rawBody: formData })
}

/** An existing album by id, or a new album by name (artist '' = the track artist). */
export type AlbumChoice = { id: string } | { name: string; artist: string; provider_id?: string }

/** A search result or an opened album, with what "in library X of Y" needs. */
export interface AlbumResult extends AlbumSummary {
  in_library_count: number
  song_count: number
  /** Every song you can see on it is private. */
  private?: boolean
  /** "itunes" when its missing tracks can be checked. */
  provider?: string | null
}

export interface AlbumSearchPage {
  items: AlbumResult[]
  has_more: boolean
  /** Asked with the artists: the album a song tagged `q` by them would land on, however spelled. */
  key_match?: AlbumResult | null
}

export interface CatalogSong {
  uuid: string
  url: string
  properties: Properties | null
  artwork_cached: boolean
  artwork_updated_at: number | null
  owner_id: string | null
  source: string | null
  album_id: string | null
  in_library: boolean
}

/** The album's catalog list: your songs on it, then public ones you don't have. */
export interface AlbumDetail {
  album: AlbumResult
  songs: CatalogSong[]
}

export async function fetchAlbum(albumId: string): Promise<AlbumDetail | undefined> {
  return await fetchData<AlbumDetail>({ url: `${API_V1}/albums/${encodeURIComponent(albumId)}`, method: 'GET' })
}

/** An iTunes album. */
export interface StoreAlbum {
  provider_id: string
  name: string
  artist: string
  track_count: number | null
}

/** An iTunes album that has songs on songbird. */
export interface StoreMatch {
  provider_id: string
  album_id: string
  song_count: number
  in_library_count: number
}

/** iTunes tracks no song on the server stands for; null missing: no iTunes album matches, or with error, iTunes failed. */
export interface MissingTracks {
  album: AlbumResult
  songs: CatalogSong[]
  missing: Properties[] | null
  error: boolean
  /** The iTunes album the tracks were checked against. */
  match?: StoreAlbum | null
}

export async function fetchMissingTracks(albumId: string, providerId?: string): Promise<MissingTracks | undefined> {
  const pick = providerId ? `?${new URLSearchParams({ provider_id: providerId })}` : ''
  return await fetchData<MissingTracks>({ url: `${API_V1}/albums/${encodeURIComponent(albumId)}/missing${pick}`, method: 'GET' })
}

/** Which of these iTunes albums have songs on songbird. */
export async function matchStoreAlbums(albums: AlbumProps[]): Promise<StoreMatch[]> {
  const items = albums.map(a => ({ provider_id: String(a.collectionId), name: a.collectionName, artist: a.artistName }))
  const res = await fetchData<{ matches: StoreMatch[] }>({ url: `${API_V1}/albums/match`, method: 'POST', body: { items } })
  return res?.matches ?? []
}

/** Admins: moves an album's songs and share links onto `into` and deletes it. */
export async function mergeAlbum(albumId: string, into: string): Promise<void> {
  const result = await fetchData<{ survivor_id: string }>({ url: `${API_V1}/admin/albums/${encodeURIComponent(albumId)}/merge`, method: 'POST', body: { into } })
  if (!result) throw new FetchError('failed to merge albums')
}

/** Adds the album's catalog songs you don't have; returns how many. */
export async function addAlbumToLibrary(albumId: string): Promise<number> {
  const res = await fetchData<{ added: number }>({ url: `${API_V1}/albums/${encodeURIComponent(albumId)}/library`, method: 'POST' })
  return res?.added ?? 0
}

/** Albums the caller can see whose name or artist contains `q`, by name. */
export async function searchAlbums(q: string, limit = 10, offset = 0, signal?: AbortSignal, artists?: { album: string; track: string }): Promise<AlbumSearchPage> {
  const qs = new URLSearchParams({ q, limit: String(limit), offset: String(offset) })
  if (artists) {
    qs.set('album_artist', artists.album)
    qs.set('track_artist', artists.track)
  }
  return await fetchData<AlbumSearchPage>({ url: `${API_V1}/albums?${qs}`, method: 'GET', signal }) ?? { items: [], has_more: false }
}

export function isLosslessEligible(p: EditParams): boolean {
  return (
    Math.abs(p.volume - 1.0) < 1e-6 &&
    Math.abs(p.speed - 1.0) < 0.001 &&
    !p.normalize &&
    p.fades.length === 0 &&
    p.cuts.every(c => (c.fade_in || 0) === 0 && (c.fade_out || 0) === 0)
  )
}

export interface EditJobResponse {
  job_id: string
  status: 'pending' | 'processing' | 'done' | 'failed'
  result_song_id: string | null
  error: string | null
  lossless: boolean | null
  /** The save went through, but the new art could not be stored. */
  artwork_failed?: boolean
}

export async function createEditJob(
  songId: string,
  params: EditParams,
  overwrite = false,
  asOriginal = false,
): Promise<EditJobResponse | undefined> {
  return fetchData<EditJobResponse>({
    url: `${API_V1}/edit/songs/${songId}`,
    method: 'POST',
    body: { params, overwrite, as_original: asOriginal },
  })
}

export async function pollEditJob(jobId: string): Promise<EditJobResponse | undefined> {
  return fetchData<EditJobResponse>({ url: `${API_V1}/edit/jobs/${jobId}`, method: 'GET' })
}

export async function fetchEditDraft(songId: string): Promise<DraftWithMeta | undefined> {
  return fetchData<DraftWithMeta>({ url: `${API_V1}/edit/songs/${songId}/draft`, method: 'GET', silentStatuses: [404] })
}

export async function saveEditDraft(songId: string, params: EditParams): Promise<void> {
  await fetchData({ url: `${API_V1}/edit/songs/${songId}/draft`, method: 'PUT', body: params, responseType: ResponseTypes.none })
  window.dispatchEvent(new CustomEvent(EVENTS.draftChanged))
}

export async function deleteEditDraft(songId: string): Promise<void> {
  await fetchData({ url: `${API_V1}/edit/songs/${songId}/draft`, method: 'DELETE', responseType: ResponseTypes.none })
  window.dispatchEvent(new CustomEvent(EVENTS.draftChanged))
}

export interface Playlist {
  id: string
  name: string
  icon?: string | null
  created_at: string
  updated_at: string
  song_count: number
}

export interface PlaylistSong {
  uuid: string
  url: string
  properties: Properties | null
  artwork_cached: boolean
  artwork_updated_at?: number | null
  owner_id: string | null
}

export async function fetchPlaylists(): Promise<Playlist[]> {
  try {
    const result = await fetchData<Playlist[]>({ url: `${API_V1}/playlists`, method: 'GET' })
    if (result !== undefined) {
      if (typeof window !== 'undefined') cacheLibraryData('playlists', result)
      return result
    }
    return []
  } catch (error) {
    if (error instanceof FetchError && error.status === 0) {
      return await getCachedData<Playlist[]>('playlists') ?? []
    }
    throw error
  }
}

export async function createPlaylist(name: string, icon?: string | null): Promise<Playlist> {
  const result = await fetchData<Playlist>({ url: `${API_V1}/playlists`, method: 'POST', body: { name, icon } })
  if (!result) throw new FetchError('failed to create playlist')
  return result
}

export async function renamePlaylist(id: string, name: string, icon?: string | null): Promise<Playlist> {
  const result = await fetchData<Playlist>({ url: `${API_V1}/playlists/${id}`, method: 'PATCH', body: { name, icon } })
  if (!result) throw new FetchError('failed to rename playlist')
  return result
}

export async function deletePlaylist(id: string): Promise<void> {
  await fetchData({ url: `${API_V1}/playlists/${id}`, method: 'DELETE', responseType: ResponseTypes.none })
}

export async function fetchPlaylistSongs(id: string): Promise<PlaylistSong[]> {
  try {
    const result = await fetchData<PlaylistSong[]>({ url: `${API_V1}/playlists/${id}/songs`, method: 'GET' })
    if (result !== undefined) {
      if (typeof window !== 'undefined') cacheLibraryData(`playlist-songs:${id}`, result)
      return result
    }
    return []
  } catch (error) {
    if (error instanceof FetchError && error.status === 0) {
      return await getCachedData<PlaylistSong[]>(`playlist-songs:${id}`) ?? []
    }
    throw error
  }
}

export async function addSongToPlaylist(playlistId: string, songUuid: string): Promise<'ok' | 'duplicate'> {
  try {
    await fetchData({ url: `${API_V1}/playlists/${playlistId}/songs`, method: 'POST', body: { song_uuid: songUuid }, responseType: ResponseTypes.none })
    return 'ok'
  } catch (e) {
    if (e instanceof FetchError && e.status === 409) return 'duplicate'
    throw e
  }
}

export async function bulkAddSongsToPlaylist(playlistId: string, songUuids: string[]): Promise<void> {
  await fetchData({ url: `${API_V1}/playlists/${playlistId}/songs/bulk`, method: 'POST', body: { song_uuids: songUuids }, responseType: ResponseTypes.none })
}

export async function removeSongFromPlaylist(playlistId: string, songUuid: string): Promise<void> {
  await fetchData({ url: `${API_V1}/playlists/${playlistId}/songs/${songUuid}`, method: 'DELETE', responseType: ResponseTypes.none })
}

export async function bulkRemoveSongsFromPlaylist(playlistId: string, songUuids: string[]): Promise<void> {
  await fetchData({ url: `${API_V1}/playlists/${playlistId}/songs/bulk`, method: 'DELETE', body: { song_uuids: songUuids }, responseType: ResponseTypes.none })
}

export async function reorderPlaylistSongs(playlistId: string, songUuids: string[]): Promise<void> {
  await fetchData({ url: `${API_V1}/playlists/${playlistId}/songs`, method: 'PATCH', body: { song_uuids: songUuids }, responseType: ResponseTypes.none })
}

export async function fetchServerOfflineSongs(): Promise<string[]> {
  return await fetchData<string[]>({ url: `${API_V1}/library/offline`, method: 'GET' }) ?? []
}

export async function syncOfflineSongs(localIds: string[]): Promise<string[]> {
  const result = await fetchData<{ server_only: string[] }>({
    url: `${API_V1}/library/offline/sync`,
    method: 'POST',
    body: { song_ids: localIds },
  })
  return result?.server_only ?? []
}

export async function addServerOfflineSong(songId: string): Promise<void> {
  await fetchData({ url: `${API_V1}/library/offline/${songId}`, method: 'POST', responseType: ResponseTypes.none })
}

export async function removeServerOfflineSong(songId: string): Promise<void> {
  await fetchData({ url: `${API_V1}/library/offline/${songId}`, method: 'DELETE', responseType: ResponseTypes.none })
}

export async function clearServerOfflineSongs(): Promise<void> {
  await fetchData({ url: `${API_V1}/library/offline`, method: 'DELETE', responseType: ResponseTypes.none })
}

export interface EligibleSong {
  uuid: string
  properties: Properties | null
  eligible: boolean
  missing_fields: string[]
  artwork_cached: boolean
  artwork_updated_at?: number | null
}

export async function fetchEligibleSongs(): Promise<EligibleSong[]> {
  return await fetchData<EligibleSong[]>({ url: `${API_V1}/library/eligible`, method: 'GET' }) ?? []
}

export interface SongEligibility {
  eligible: boolean
  missing_fields: string[]
}

export async function fetchSongEligibility(songId: string): Promise<SongEligibility | undefined> {
  return await fetchData<SongEligibility>({ url: `${API_V1}/properties/${songId}/eligible`, method: 'GET' })
}

export async function publishSongs(songIds: string[]): Promise<number> {
  const result = await fetchData<{ published: number }>({ url: `${API_V1}/library/publish`, method: 'POST', body: { song_ids: songIds } })
  if (!result) throw new FetchError('failed to publish songs')
  return result.published
}

export type AudioFormat = 'mp3' | 'm4a'

export interface UserSettings {
  audio_format: AudioFormat
}

export async function fetchSettings(): Promise<UserSettings> {
  const result = await fetchData<UserSettings>({ url: `${API_V1}/settings`, method: 'GET' })
  return result ?? { audio_format: 'mp3' }
}

export async function updateSettings(settings: UserSettings): Promise<UserSettings> {
  const result = await fetchData<UserSettings>({ url: `${API_V1}/settings`, method: 'PUT', body: settings })
  return result ?? settings
}

// --- Lidarr album requests (songbirdapi v0.4.0; every route 404s when Lidarr is off) ---

export const LIDARR_URL = `${API_V1}/lidarr`;

export interface LidarrAlbum {
  foreign_album_id: string;
  title: string | null;
  artist: string | null;
  year: number | null;
  track_count: number | null;
  cover_url: string | null;
  album_type: string | null;
  request: { id: string; status: LidarrStatus } | null;
  in_songbird: { album_id: string; songs: number } | null;
}

export interface LidarrRelease { title: string | null; indexer: string | null; size: number | null }

export interface LidarrDetail {
  release?: LidarrRelease;
  progress?: number | null;
  eta_s?: number | null;
  speed_bps?: number | null;
  peers?: number | null;
  seeders?: number | null;
  stalled?: boolean;
  stalled_since?: string | null;
  problem?: string | null;
  releases_found?: number;
  rejections?: { reason: string; count: number }[];
  partial?: { have: number; of: number } | null;
  /** Why the rest of a partial album isn't searched (it could replace Lidarr's files). */
  search_blocked?: string | null;
}

export interface LidarrEvent { at: string | null; kind: string; message: string; data: Record<string, unknown> }

export interface LidarrRequest {
  id: string;
  foreign_album_id: string;
  title: string;
  artist: string;
  year: number | null;
  cover_url: string | null;
  status: LidarrStatus;
  reason: LidarrReason | null;
  requested_by: string | null;
  from_lidarr: boolean;
  detail: LidarrDetail;
  album_id: string | null;
  tracks_total: number;
  tracks_imported: number;
  tracks_existing: number;
  tracks_private: number;
  last_search_at: string | null;
  last_check_at: string | null;
  created_at: string | null;
  updated_at: string | null;
  events?: LidarrEvent[];
}

/** True when the API has Lidarr requests turned on. */
/** Whether the API has album requests on. An API from before them answers 404: off. */
export async function fetchLidarrEnabled(): Promise<boolean> {
  const res = await fetchData<{ enabled: boolean }>({
    url: `${LIDARR_URL}/enabled`,
    method: "GET",
    silentStatuses: [404],
  });
  return res?.enabled === true;
}

export async function searchLidarr(query: string): Promise<LidarrAlbum[]> {
  const params = new URLSearchParams({ q: query });
  const found = await fetchData<{ items: LidarrAlbum[] }>({
    url: `${LIDARR_URL}/search?${params.toString()}`,
    method: "GET",
  });
  return found?.items ?? [];
}

export async function createLidarrRequest(foreignAlbumId: string): Promise<LidarrRequest | undefined> {
  return fetchData<LidarrRequest>({
    url: `${LIDARR_URL}/requests`,
    method: "POST",
    body: { foreign_album_id: foreignAlbumId },
  });
}

export async function fetchLidarrRequests(scope: 'mine' | 'all' = 'mine'): Promise<LidarrRequest[]> {
  const page = await fetchData<{ total: number; items: LidarrRequest[] }>({
    url: `${LIDARR_URL}/requests?scope=${scope}&limit=100`,
    method: "GET",
  });
  return page?.items ?? [];
}

export async function fetchLidarrRequest(id: string): Promise<LidarrRequest | undefined> {
  return fetchData<LidarrRequest>({ url: `${LIDARR_URL}/requests/${encodeURIComponent(id)}`, method: "GET" });
}

export async function retryLidarrRequest(id: string): Promise<LidarrRequest | undefined> {
  return fetchData<LidarrRequest>({ url: `${LIDARR_URL}/requests/${encodeURIComponent(id)}/retry`, method: "POST" });
}

export async function checkLidarrRequest(id: string): Promise<LidarrRequest | undefined> {
  return fetchData<LidarrRequest>({ url: `${LIDARR_URL}/requests/${encodeURIComponent(id)}/check`, method: "POST" });
}
