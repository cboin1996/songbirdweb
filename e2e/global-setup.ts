import { request, type FullConfig } from '@playwright/test'
import { BENCH_USER, BENCH_PASS, seedBenchLibrary } from './seed-bench'
const fs = require('fs')
const path = require('path')

// __dirname should be the e2e directory (where this file lives)
let __dirname = path.resolve(path.dirname(__filename || '.'), '.')
// Fallback if __filename isn't available
if (!__dirname || __dirname === '.') {
  __dirname = path.resolve(process.cwd(), 'e2e')
}

try {
  for (const line of fs.readFileSync(path.resolve(__dirname, '../.env.local'), 'utf-8').split('\n')) {
    const eq = line.indexOf('=')
    if (eq > 0) process.env[line.slice(0, eq).trim()] ??= line.slice(eq + 1).trim()
  }
} catch (e) {
  // Ignore if .env.local not found
}

const API_BASE = process.env.E2E_API_BASE_URL || process.env.NEXT_PUBLIC_API_BASE_URL || 'http://localhost:8000'
const API_V1 = `${API_BASE}/v1`
const TEST_USER = process.env.TEST_USERNAME!
const TEST_PASS = process.env.TEST_PASSWORD!
const ADMIN_USER = process.env.E2E_ADMIN_USERNAME!
const ADMIN_PASS = process.env.E2E_ADMIN_PASSWORD!
const EDITOR_USER = process.env.E2E_EDITOR_USERNAME!
const EDITOR_PASS = process.env.E2E_EDITOR_PASSWORD!
const BULK_USER = process.env.E2E_BULK_USERNAME!
const BULK_PASS = process.env.E2E_BULK_PASSWORD!
const IMPORT_USER = process.env.E2E_IMPORT_USERNAME!
const IMPORT_PASS = process.env.E2E_IMPORT_PASSWORD!
const QUEUE_USER = process.env.E2E_QUEUE_USERNAME!
const QUEUE_PASS = process.env.E2E_QUEUE_PASSWORD!
const PLAYER_USER = process.env.E2E_PLAYER_USERNAME!
const PLAYER_PASS = process.env.E2E_PLAYER_PASSWORD!
const SYNC_USER = process.env.E2E_SYNC_USERNAME!
const SYNC_PASS = process.env.E2E_SYNC_PASSWORD!
const DOWNLOAD_USER = process.env.E2E_DOWNLOAD_USERNAME!
const DOWNLOAD_PASS = process.env.E2E_DOWNLOAD_PASSWORD!
const SETTINGS_USER = process.env.E2E_SETTINGS_USERNAME!
const SETTINGS_PASS = process.env.E2E_SETTINGS_PASSWORD!
const LIBRARY_USER = process.env.E2E_LIBRARY_USERNAME!
const LIBRARY_PASS = process.env.E2E_LIBRARY_PASSWORD!
const SEARCH_USER = process.env.E2E_SEARCH_USERNAME!
const SEARCH_PASS = process.env.E2E_SEARCH_PASSWORD!
const ERROR_USER = process.env.E2E_ERROR_USERNAME!
const ERROR_PASS = process.env.E2E_ERROR_PASSWORD!
// Specs whose tests run in parallel and change their user's library, queue or
// offline list on the server get one user per worker (see workerUsername in helpers.ts).
const perWorker = (base: string, workers: number) => Array.from({ length: workers }, (_, w) => `${base}-w${w}`)
const OFFLINE_USER = process.env.E2E_OFFLINE_USERNAME!
const OFFLINE_PASS = process.env.E2E_OFFLINE_PASSWORD!
// A second user for the offline specs that run beside offline-songs on another worker.
const OFFLINE_ART_USER = `${OFFLINE_USER}-art`
const OFFLINE_LIBRARY_USER = `${OFFLINE_USER}-lib`
const PREFETCH_USER = `${OFFLINE_USER}-prefetch`
const OFFLINE_TABS_USER = `${OFFLINE_USER}-tabs`
// Visits shared albums and playlists signed in: adding from a link changes its library.
const SHARE_VISITOR_USER = `${OFFLINE_USER}-share`

// Songs to import into the test user's library. no-tags.mp3 is intentionally
// excluded — it's used by import.spec.ts to test the failed-import path.
const FIXTURES_DIR = path.resolve(__dirname, 'fixtures/songs')
const SEED_FILES = [
    'Nothing Else Matters.mp3',
    'The Sound of Silence.mp3',
    'Take It Easy.mp3',
    'Landslide.m4a',
    'TheWinnerTakesItAll-ABBA.mp3',
    'Beverly Hills.mp3',
    'Night Train.mp3',
    'deja vu.m4a',
    'AURORA - When The Dark Dresses Light.m4a',
]

async function importAndWait(ctx: Awaited<ReturnType<typeof request.newContext>>, filePath: string): Promise<void> {
    const filename = path.basename(filePath)
    const buffer = fs.readFileSync(filePath)
    const mimeType = filePath.endsWith('.mp3') ? 'audio/mpeg' : 'audio/mp4'

    const res = await ctx.post(`${API_V1}/import`, {
        multipart: { file: { name: filename, mimeType, buffer } },
    })
    if (!res.ok()) {
        console.warn(`[global-setup] import POST failed for ${filename}: ${res.status()}`)
        return
    }
    const { job_id } = await res.json()

    // Poll until terminal status (done / duplicate / failed).
    for (let i = 0; i < 30; i++) {
        await new Promise(r => setTimeout(r, 500))
        const poll = await ctx.get(`${API_V1}/import/${job_id}`)
        if (!poll.ok()) continue
        const job = await poll.json()
        if (job.status === 'done') {
            console.log(`[global-setup] imported: ${filename}`)
            return
        }
        if (job.status === 'duplicate') {
            // Song already in system — add it to this user's library.
            const uuid = job.duplicate_of
            if (uuid) await ctx.post(`${API_V1}/library/${uuid}`)
            console.log(`[global-setup] duplicate (added to library): ${filename}`)
            return
        }
        if (job.status === 'failed') {
            console.warn(`[global-setup] import failed: ${filename} — ${job.error ?? ''}`)
            return
        }
    }
    console.warn(`[global-setup] import timed out: ${filename}`)
}

// One login per Playwright worker, saved as <name>.w<N>.json. The API rotates
// refresh tokens and revokes a session when it sees a token it already replaced,
// so tests running in parallel must not start from the same login.
// With `only`, the one worker's login: a user that belongs to that worker alone.
async function saveWorkerSessions(username: string, password: string, name: string, workers: number, only?: number): Promise<void> {
    const authDir = path.resolve(__dirname, '.auth')
    if (!fs.existsSync(authDir)) fs.mkdirSync(authDir, { recursive: true })
    for (let w = only ?? 0; w < (only === undefined ? workers : only + 1); w++) {
        const ctx = await request.newContext({ baseURL: API_BASE })
        const res = await ctx.post(`${API_V1}/auth/login`, { data: { username, password } })
        if (!res.ok()) throw new Error(`Login failed for ${username} (worker ${w}): ${res.status()}`)
        await ctx.storageState({ path: path.join(authDir, `${name}.w${w}.json`) })
        await ctx.dispose()
    }
    console.log(`[global-setup] saved ${only === undefined ? workers : 1} worker sessions for ${username}`)
}

// Login as username, purge library + playlists, re-seed, save a login per worker.
async function seedUser(username: string, password: string, name: string, workers: number, only?: number): Promise<void> {
    const ctx = await request.newContext({ baseURL: API_BASE })
    const loginRes = await ctx.post(`${API_V1}/auth/login`, { data: { username, password } })
    if (!loginRes.ok()) throw new Error(`Login failed for ${username}: ${loginRes.status()}`)

    // Purge all songs from library so seeding is deterministic each run.
    const libRes = await ctx.get(`${API_V1}/songs/library`)
    const lib = libRes.ok() ? await libRes.json() : []
    if (Array.isArray(lib) && lib.length > 0) {
        const song_ids = lib.map((s: any) => s.uuid).filter(Boolean)
        if (song_ids.length > 0) {
            await ctx.delete(`${API_V1}/library/bulk`, { data: { song_ids } })
            console.log(`[global-setup] purged ${song_ids.length} songs from ${username} library`)
        }
    }

    // Purge ALL playlists (dedicated e2e accounts — anything there is test cruft).
    const plRes = await ctx.get(`${API_V1}/playlists`)
    const playlists = plRes.ok() ? await plRes.json() : []
    let purged = 0
    for (const pl of playlists) {
        if ((await ctx.delete(`${API_V1}/playlists/${pl.id}`)).ok()) purged++
    }
    if (purged > 0) console.log(`[global-setup] purged ${purged} playlists on ${username}`)

    // Re-seed library from fixtures.
    console.log(`[global-setup] seeding library for ${username}…`)
    for (const filename of SEED_FILES) {
        await importAndWait(ctx, path.join(FIXTURES_DIR, filename))
    }

    await saveWorkerSessions(username, password, name, workers, only)

    await ctx.dispose()
}

async function globalSetup(config: FullConfig) {
    const workers = config.workers
    if (!TEST_USER || !TEST_PASS) throw new Error('TEST_USERNAME and TEST_PASSWORD must be set in .env.local')
    if (!ADMIN_USER || !ADMIN_PASS) throw new Error('E2E_ADMIN_USERNAME and E2E_ADMIN_PASSWORD must be set in .env.local')
    if (!EDITOR_USER || !EDITOR_PASS) throw new Error('E2E_EDITOR_USERNAME and E2E_EDITOR_PASSWORD must be set')
    if (!BULK_USER || !BULK_PASS) throw new Error('E2E_BULK_USERNAME and E2E_BULK_PASSWORD must be set')
    if (!IMPORT_USER || !IMPORT_PASS) throw new Error('E2E_IMPORT_USERNAME and E2E_IMPORT_PASSWORD must be set')
    if (!QUEUE_USER || !QUEUE_PASS) throw new Error('E2E_QUEUE_USERNAME and E2E_QUEUE_PASSWORD must be set')
    if (!PLAYER_USER || !PLAYER_PASS) throw new Error('E2E_PLAYER_USERNAME and E2E_PLAYER_PASSWORD must be set')
    if (!SYNC_USER || !SYNC_PASS) throw new Error('E2E_SYNC_USERNAME and E2E_SYNC_PASSWORD must be set')
    if (!DOWNLOAD_USER || !DOWNLOAD_PASS) throw new Error('E2E_DOWNLOAD_USERNAME and E2E_DOWNLOAD_PASSWORD must be set')
    if (!SETTINGS_USER || !SETTINGS_PASS) throw new Error('E2E_SETTINGS_USERNAME and E2E_SETTINGS_PASSWORD must be set')
    if (!LIBRARY_USER || !LIBRARY_PASS) throw new Error('E2E_LIBRARY_USERNAME and E2E_LIBRARY_PASSWORD must be set')
    if (!SEARCH_USER || !SEARCH_PASS) throw new Error('E2E_SEARCH_USERNAME and E2E_SEARCH_PASSWORD must be set')
    if (!ERROR_USER || !ERROR_PASS) throw new Error('E2E_ERROR_USERNAME and E2E_ERROR_PASSWORD must be set')
    if (!OFFLINE_USER || !OFFLINE_PASS) throw new Error('E2E_OFFLINE_USERNAME and E2E_OFFLINE_PASSWORD must be set')

    // --- Admin: create all test users if missing ---
    const admin = await request.newContext({ baseURL: API_BASE })
    const adminLogin = await admin.post(`${API_V1}/auth/login`, {
        data: { username: ADMIN_USER, password: ADMIN_PASS },
    })
    if (!adminLogin.ok()) throw new Error(`Admin login failed: ${adminLogin.status()}`)

    // Fetch users once; create any that are missing.
    // The endpoint pages at 20 by default; ask for the maximum so a database that
    // already holds more users doesn't look like it is missing ours (409 on register).
    const usersRes = await admin.get(`${API_V1}/admin/users?limit=200`)
    const usersRaw = usersRes.ok() ? await usersRes.json() : []
    const users: any[] = Array.isArray(usersRaw) ? usersRaw : usersRaw.users ?? []
    const usernames = new Set(users.map((u: any) => u.username))

    const allTestUsers = [
        { username: TEST_USER, password: TEST_PASS },
        { username: EDITOR_USER, password: EDITOR_PASS },
        { username: BULK_USER, password: BULK_PASS },
        { username: IMPORT_USER, password: IMPORT_PASS },
        ...perWorker(QUEUE_USER, workers).map(username => ({ username, password: QUEUE_PASS })),
        { username: PLAYER_USER, password: PLAYER_PASS },
        { username: SYNC_USER, password: SYNC_PASS },
        { username: DOWNLOAD_USER, password: DOWNLOAD_PASS },
        { username: SETTINGS_USER, password: SETTINGS_PASS },
        { username: LIBRARY_USER, password: LIBRARY_PASS },
        { username: SEARCH_USER, password: SEARCH_PASS },
        ...perWorker(ERROR_USER, workers).map(username => ({ username, password: ERROR_PASS })),
        { username: OFFLINE_USER, password: OFFLINE_PASS },
        { username: OFFLINE_ART_USER, password: OFFLINE_PASS },
        { username: OFFLINE_LIBRARY_USER, password: OFFLINE_PASS },
        { username: PREFETCH_USER, password: OFFLINE_PASS },
        { username: OFFLINE_TABS_USER, password: OFFLINE_PASS },
        { username: SHARE_VISITOR_USER, password: OFFLINE_PASS },
        ...(process.env.E2E_SEED_BENCH ? [{ username: BENCH_USER, password: BENCH_PASS }] : []),
    ]

    for (const u of allTestUsers) {
        if (!usernames.has(u.username)) {
            const reg = await admin.post(`${API_V1}/auth/register`, {
                data: { username: u.username, password: u.password, email: `${u.username}@e2e.local` },
            })
            if (!reg.ok()) throw new Error(`Failed to create user ${u.username}: ${reg.status()} ${await reg.text()}`)
            console.log(`[global-setup] created user: ${u.username}`)
        }
    }

    // Ensure test user and error user have admin role (needed for admin.spec.ts and error-states admin tests).
    const usersBody = (await (await admin.get(`${API_V1}/admin/users?limit=200`)).json()) as any
    const usersAfter = Array.isArray(usersBody) ? usersBody : usersBody.users
    for (const name of [TEST_USER, ...perWorker(ERROR_USER, workers)]) {
        const record = usersAfter.find((u: any) => u.username === name)
        if (record && record.role !== 'admin') {
            await admin.patch(`${API_V1}/admin/users/${record.id}`, { data: { role: 'admin' } })
            console.log(`[global-setup] promoted ${name} to admin`)
        }
    }
    await admin.dispose()

    // --- Seed each user's library and save a login per worker ---
    // First user does real imports; the rest are duplicate-adds which are fast.
    // Seed the first user sequentially, then parallelize the rest.
    await seedUser(TEST_USER, TEST_PASS, 'test-user', workers)

    // The benchmark user's 1000 synthetic songs reuse the fixture files stored above.
    if (process.env.E2E_SEED_BENCH) {
        const seeded = await seedBenchLibrary()
        console.log(`[global-setup] bench library: ${seeded.skipped ? 'already seeded' : `${seeded.inserted} songs in ${seeded.ms} ms`}`)
    }
    await Promise.all([
        seedUser(EDITOR_USER, EDITOR_PASS, 'editor-user', workers),
        seedUser(BULK_USER, BULK_PASS, 'bulk-user', workers),
        seedUser(IMPORT_USER, IMPORT_PASS, 'import-user', workers),
        ...perWorker(QUEUE_USER, workers).map((u, w) => seedUser(u, QUEUE_PASS, 'queue-user', workers, w)),
        seedUser(PLAYER_USER, PLAYER_PASS, 'player-user', workers),
        seedUser(SYNC_USER, SYNC_PASS, 'sync-user', workers),
        seedUser(DOWNLOAD_USER, DOWNLOAD_PASS, 'download-user', workers),
        seedUser(SETTINGS_USER, SETTINGS_PASS, 'settings-user', workers),
        seedUser(LIBRARY_USER, LIBRARY_PASS, 'library-user', workers),
        seedUser(SEARCH_USER, SEARCH_PASS, 'search-user', workers),
        ...perWorker(ERROR_USER, workers).map((u, w) => seedUser(u, ERROR_PASS, 'error-user', workers, w)),
        seedUser(OFFLINE_USER, OFFLINE_PASS, 'offline-user', workers),
        seedUser(OFFLINE_ART_USER, OFFLINE_PASS, 'offline-art-user', workers),
        seedUser(OFFLINE_LIBRARY_USER, OFFLINE_PASS, 'offline-library-user', workers),
        seedUser(PREFETCH_USER, OFFLINE_PASS, 'prefetch-user', workers),
        seedUser(OFFLINE_TABS_USER, OFFLINE_PASS, 'offline-tabs-user', workers),
        seedUser(SHARE_VISITOR_USER, OFFLINE_PASS, 'share-visitor-user', workers),
    ])
}

export default globalSetup
