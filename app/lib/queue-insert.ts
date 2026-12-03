/**
 * Play next / play last for one or many songs, as the API's bulk queue insert
 * does it, so the player and the server end up with the same queue.
 *
 * - "next": after the current song and any earlier "play next" songs, and
 *   in the shuffle order after the current
 *   position and those earlier songs.
 * - "last": end of the queue and end of the shuffle order.
 * - A song already queued moves; the song playing now never does; repeats drop.
 */
export interface QueueState<T extends { uuid: string }> {
    queue: T[]
    index: number
    manualNext: T[]
    shuffle: boolean
    order: number[]
    shufflePos: number
}

export type QueuePosition = 'next' | 'last'

export function queueSongs<T extends { uuid: string }>(
    start: QueueState<T>,
    songs: T[],
    position: QueuePosition,
): QueueState<T> & { added: T[] } {
    const queue = [...start.queue]
    let index = start.index
    let manualNext = [...start.manualNext]
    let order = [...start.order]
    let shufflePos = start.shufflePos
    const shuffled = start.shuffle && order.length > 0
    const currentId = queue[index]?.uuid

    const seen = new Set<string>()
    const added = songs.filter(song => {
        if (song.uuid === currentId || seen.has(song.uuid)) return false
        seen.add(song.uuid)
        return true
    })

    for (const song of added) {
        const at = queue.findIndex(q => q.uuid === song.uuid)
        if (at < 0) continue
        queue.splice(at, 1)
        if (shuffled) {
            const removedPos = order.indexOf(at)
            order = order.filter(i => i !== at).map(i => (i > at ? i - 1 : i))
            if (removedPos >= 0 && removedPos < shufflePos) shufflePos = Math.max(0, shufflePos - 1)
        }
        if (at < index) index -= 1
        manualNext = manualNext.filter(m => m.uuid !== song.uuid)
    }

    if (position === 'last') {
        for (const song of added) {
            queue.push(song)
            if (shuffled) order.push(queue.length - 1)
        }
    } else {
        const insertAt = Math.min(Math.max(index, -1) + 1 + manualNext.length, queue.length)
        const earlier = manualNext.length
        added.forEach((song, k) => {
            const at = insertAt + k
            queue.splice(at, 0, song)
            if (shuffled) {
                order = order.map(i => (i >= at ? i + 1 : i))
                order.splice(shufflePos + 1 + earlier + k, 0, at)
            }
        })
        manualNext = [...manualNext, ...added]
    }

    return { queue, index, manualNext, shuffle: start.shuffle, order, shufflePos, added }
}

/**
 * A shuffle order with the "play next" songs (the queue slots right after the
 * current one) moved to follow it, so the queue shows what will really play.
 */
export function pinPlayNext(order: number[], index: number, count: number): { order: number[]; pos: number } {
    const pinned = Array.from({ length: count }, (_, k) => index + 1 + k).filter(i => order.includes(i))
    const rest = order.filter(i => !pinned.includes(i))
    const pos = rest.indexOf(index)
    rest.splice(pos + 1, 0, ...pinned)
    return { order: rest, pos: Math.max(0, pos) }
}
