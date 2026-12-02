'use client'
import { useCallback } from 'react'
import { usePlayerStateNow } from './player'
import { useOfflineSave } from '../lib/offline-save-context'
import { useToast } from './toast'
import { isOffline } from '../lib/offline-signal'
import { pickStartSong } from '../lib/start-pick'

/**
 * The song a play-everything button starts on: the first, or with shuffle on a
 * random one. Offline, only a saved song; null (with a toast when nothing is
 * saved) means don't start.
 */
export function useStartSong() {
    const playerNow = usePlayerStateNow()
    const { cachedIds, cachedIdsStatus } = useOfflineSave()
    const { showToast } = useToast()
    return useCallback(<T extends { uuid: string }>(songs: T[]): T | null => {
        const savedIds = isOffline() && cachedIdsStatus === 'scanned' ? cachedIds : null
        const pick = pickStartSong(songs, { shuffle: playerNow().shuffle, savedIds })
        if (!pick) return null
        if ('nothingSaved' in pick) { showToast('nothing saved offline'); return null }
        return pick.song
    }, [playerNow, cachedIds, cachedIdsStatus, showToast])
}
