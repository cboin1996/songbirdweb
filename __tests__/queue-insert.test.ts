import { queueSongs, pinPlayNext, type QueueState } from '../app/lib/queue-insert'

const s = (uuid: string) => ({ uuid })
const ids = (xs: { uuid: string }[]) => xs.map(x => x.uuid)

function state(over: Partial<QueueState<{ uuid: string }>>): QueueState<{ uuid: string }> {
    return { queue: [], index: 0, manualNext: [], shuffle: false, order: [], shufflePos: 0, ...over }
}

// Same cases as the API's bulk-insert tests: client and server must agree.
describe('queueSongs', () => {
    test('last appends all, in order, and keeps the current song', () => {
        const r = queueSongs(state({ queue: [s('a'), s('b')] }), [s('x'), s('y')], 'last')
        expect(ids(r.queue)).toEqual(['a', 'b', 'x', 'y'])
        expect(r.index).toBe(0)
        expect(ids(r.added)).toEqual(['x', 'y'])
    })

    test('next goes straight after the current song, ahead of earlier play-nexts', () => {
        const r = queueSongs(state({ queue: [s('a'), s('m'), s('b'), s('c')], manualNext: [s('m')] }), [s('x'), s('y')], 'next')
        expect(ids(r.queue)).toEqual(['a', 'x', 'y', 'm', 'b', 'c'])
        expect(ids(r.manualNext)).toEqual(['x', 'y', 'm'])
        expect(r.index).toBe(0)
    })

    test('last with shuffle on is last in the shuffle order', () => {
        const r = queueSongs(state({ queue: [s('a'), s('b'), s('c')], index: 2, shuffle: true, order: [2, 0, 1] }), [s('z')], 'last')
        expect(ids(r.queue)).toEqual(['a', 'b', 'c', 'z'])
        expect(r.order).toEqual([2, 0, 1, 3])
    })

    test('next with shuffle on plays right after the current song', () => {
        const r = queueSongs(state({ queue: [s('a'), s('b'), s('c')], index: 2, shuffle: true, order: [2, 0, 1] }), [s('x'), s('y')], 'next')
        expect(ids(r.queue)).toEqual(['a', 'b', 'c', 'x', 'y'])
        expect(r.order).toEqual([2, 3, 4, 0, 1])
    })

    test('a second next with shuffle on jumps ahead of the first in the shuffle order too', () => {
        const r = queueSongs(state({ queue: [s('a'), s('m'), s('b')], manualNext: [s('m')], shuffle: true, order: [0, 1, 2] }), [s('x')], 'next')
        expect(ids(r.queue)).toEqual(['a', 'x', 'm', 'b'])
        expect(r.order.map(i => r.queue[i].uuid)).toEqual(['a', 'x', 'm', 'b'])
    })

    test('a fresh shuffle order keeps the play-nexts right after the current song', () => {
        expect(pinPlayNext([1, 4, 0, 3, 2], 1, 2)).toEqual({ order: [1, 2, 3, 4, 0], pos: 0 })
        expect(pinPlayNext([4, 2, 1, 0, 3], 1, 1)).toEqual({ order: [4, 1, 2, 0, 3], pos: 1 })
        expect(pinPlayNext([1, 0], 1, 0)).toEqual({ order: [1, 0], pos: 0 })
    })

    test('a queued song moves to the end', () => {
        const r = queueSongs(state({ queue: [s('a'), s('b'), s('c'), s('d')], index: 2, manualNext: [s('d')] }), [s('a'), s('d')], 'last')
        expect(ids(r.queue)).toEqual(['b', 'c', 'a', 'd'])
        expect(r.index).toBe(1)
        expect(r.manualNext).toEqual([])
    })

    test('a moved song before the shuffle position steps the position back', () => {
        const r = queueSongs(state({ queue: [s('a'), s('b'), s('c')], index: 2, shuffle: true, order: [0, 2, 1], shufflePos: 1 }), [s('a')], 'last')
        expect(ids(r.queue)).toEqual(['b', 'c', 'a'])
        expect(r.order).toEqual([1, 0, 2])
        expect(r.shufflePos).toBe(0)
        expect(r.index).toBe(1)
    })

    test('never moves the playing song, and drops repeats', () => {
        const r = queueSongs(state({ queue: [s('a'), s('b')] }), [s('a'), s('x'), s('x')], 'last')
        expect(ids(r.queue)).toEqual(['a', 'b', 'x'])
        expect(ids(r.added)).toEqual(['x'])
    })

    test('into an empty queue', () => {
        const r = queueSongs(state({ queue: [], index: -1 }), [s('x'), s('y')], 'next')
        expect(ids(r.queue)).toEqual(['x', 'y'])
    })
})
