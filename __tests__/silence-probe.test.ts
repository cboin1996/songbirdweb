// A request that is slow makes the app ask the server something small. Two rules:
// a request answered while that question is out leaves the server reachable, and slow
// requests share one question instead of asking one each.
import { EVENTS } from '../app/lib/events'

type Data = typeof import('../app/lib/data')

async function load(): Promise<Data> {
    let mod!: Data
    await jest.isolateModulesAsync(async () => { mod = await import('../app/lib/data') })
    return mod
}

const json = (body: unknown) => ({ ok: true, status: 200, headers: new Headers({ 'content-type': 'application/json' }), json: async () => body, text: async () => JSON.stringify(body), clone() { return this } })

let healthCalls: number
let healthDone: (r: unknown) => void
let libraryDone: (r: unknown) => void
let unreachable: number
const countUnreachable = () => { unreachable += 1 }
const realFetch = globalThis.fetch
const OVERRIDES = ['__slowRequestMs', '__silenceProbeMs', '__silenceProbeCapMs'] as const
const setOverride = (name: typeof OVERRIDES[number], ms: number) => { (window as unknown as Record<string, number>)[name] = ms }

// The health check answers after `after()` ms, or fails when the app stops waiting.
function healthAnswering(after: (n: number) => number) {
    ;(globalThis as unknown as { fetch: unknown }).fetch = (url: string, init?: RequestInit) => {
        if (!url.includes('/health')) return new Promise(r => { libraryDone = r })
        healthCalls += 1
        const ms = after(healthCalls)
        return new Promise((resolve, reject) => {
            const t = setTimeout(() => resolve(json({ ok: true })), ms)
            init?.signal?.addEventListener('abort', () => { clearTimeout(t); reject(new Error('aborted')) })
        })
    }
}

beforeEach(() => {
    jest.useFakeTimers()
    healthCalls = 0
    unreachable = 0
    window.addEventListener(EVENTS.serverUnreachable, countUnreachable)
    setOverride('__slowRequestMs', 100)
    ;(globalThis as unknown as { fetch: unknown }).fetch = (url: string) => {
        if (url.includes('/health')) { healthCalls += 1; return new Promise(r => { healthDone = r }) }
        return new Promise(r => { libraryDone = r })
    }
})
afterEach(() => {
    jest.useRealTimers()
    window.removeEventListener(EVENTS.serverUnreachable, countUnreachable)
    for (const name of OVERRIDES) delete (window as unknown as Record<string, unknown>)[name]
    globalThis.fetch = realFetch
})

describe('watchForSilence', () => {
    it('does not call the server unreachable when the slow request is answered while the question is out', async () => {
        const { fetchLibrarySongs } = await load()
        const pending = fetchLibrarySongs()
        await jest.advanceTimersByTimeAsync(150) // slow: the question goes out
        expect(healthCalls).toBe(1)
        libraryDone(json([]))
        await pending
        // the question times out unanswered afterwards
        healthDone(Promise.reject(new Error('timeout')))
        await jest.advanceTimersByTimeAsync(5000)
        expect(unreachable).toBe(0)
    })

    it('asks once for several slow requests', async () => {
        const { fetchLibrarySongs } = await load()
        void fetchLibrarySongs(); void fetchLibrarySongs(); void fetchLibrarySongs()
        await jest.advanceTimersByTimeAsync(150)
        expect(healthCalls).toBe(1)
    })

    it('on a slow but working line, gives the health check longer, so slow answers do not read as offline', async () => {
        setOverride('__silenceProbeMs', 100)
        let after = 90
        healthAnswering(() => after)
        const { fetchLibrarySongs } = await load()
        void fetchLibrarySongs() // the check answers in 90 ms, inside the 100 ms floor
        await jest.advanceTimersByTimeAsync(300)
        after = 200 // past the floor, within the line's pace (90 + 4 x 45)
        void fetchLibrarySongs()
        await jest.advanceTimersByTimeAsync(500)
        expect(healthCalls).toBe(2)
        expect(unreachable).toBe(0)
    })

    it('one unanswered health check is not enough: the next one answering keeps the app online', async () => {
        setOverride('__silenceProbeMs', 100)
        healthAnswering(n => (n === 1 ? 10_000 : 50))
        const { fetchLibrarySongs } = await load()
        void fetchLibrarySongs()
        await jest.advanceTimersByTimeAsync(1000)
        expect(healthCalls).toBe(2)
        expect(unreachable).toBe(0)
    })

    it('the second check waits twice as long, so a line slower than the estimate still answers', async () => {
        setOverride('__silenceProbeMs', 100)
        healthAnswering(n => (n === 1 ? 10_000 : 150)) // past one patience, within two
        const { fetchLibrarySongs } = await load()
        void fetchLibrarySongs()
        await jest.advanceTimersByTimeAsync(1000)
        expect(healthCalls).toBe(2)
        expect(unreachable).toBe(0)
    })

    it('two unanswered health checks in a row call the server unreachable, once', async () => {
        setOverride('__silenceProbeMs', 100)
        healthAnswering(() => 10_000)
        const { fetchLibrarySongs } = await load()
        void fetchLibrarySongs()
        await jest.advanceTimersByTimeAsync(1000)
        expect(healthCalls).toBe(2)
        expect(unreachable).toBe(1)
    })

    it('another request answered while the checks run calls them off for every waiting request', async () => {
        setOverride('__silenceProbeMs', 100)
        healthAnswering(() => 10_000)
        const { fetchLibrarySongs } = await load()
        void fetchLibrarySongs()
        await jest.advanceTimersByTimeAsync(0)
        const answerFirst = libraryDone
        void fetchLibrarySongs()
        await jest.advanceTimersByTimeAsync(150) // both slow; the first check is out
        answerFirst(json([]))
        await jest.advanceTimersByTimeAsync(1000)
        expect(healthCalls).toBe(1) // no second check: the server just answered
        expect(unreachable).toBe(0)
    })

    it('never waits longer than the cap, however slow the line has been', async () => {
        setOverride('__silenceProbeMs', 100)
        setOverride('__silenceProbeCapMs', 200)
        let after = 90
        healthAnswering(() => after)
        const { fetchLibrarySongs } = await load()
        void fetchLibrarySongs() // learns a 90 ms line: patience would be 270, then 540; capped at 200
        await jest.advanceTimersByTimeAsync(1000)
        after = 10_000
        void fetchLibrarySongs()
        await jest.advanceTimersByTimeAsync(100 + 200 + 200 + 50)
        expect(unreachable).toBe(1)
    })
})
