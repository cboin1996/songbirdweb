// Which song a play-everything button (play all, an album or playlist card, a
// pop-up's header play) starts on. With shuffle off it is the first song. With
// shuffle on it is a random one, so shuffle doesn't always open on track 1; the
// player then pins it first in the shuffle order.
//
// Offline, only saved songs can start. `savedIds` is the set of saved songs when
// the device is offline and that set is known; null means online, or offline
// with the saved set not scanned yet, and then any song may start.

export type StartPick<T> = { song: T } | { nothingSaved: true } | null

export function pickStartSong<T extends { uuid: string }>(
    songs: T[],
    opts: { shuffle: boolean; savedIds: Set<string> | null; random?: () => number },
): StartPick<T> {
    const playable = opts.savedIds ? songs.filter(s => opts.savedIds!.has(s.uuid)) : songs
    if (songs.length === 0) return null
    if (playable.length === 0) return { nothingSaved: true }
    if (!opts.shuffle) return { song: playable[0] }
    const random = opts.random ?? Math.random
    const i = Math.min(playable.length - 1, Math.floor(random() * playable.length))
    return { song: playable[i] }
}
