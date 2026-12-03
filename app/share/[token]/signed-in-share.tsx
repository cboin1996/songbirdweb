'use client'
import { useMemo, useState, useSyncExternalStore } from 'react'
import { useRouter } from 'next/navigation'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { addSharedToLibrary, addToLibrary, fetchLibrarySongs, saveSharedPlaylist, type ShareInfo } from '../../lib/data'
import { queryKeys } from '../../lib/query-keys'
import { routes } from '../../lib/routes'
import { albumSections } from '../../lib/library-grouping'
import DiscHeadingRow, { DISC_HEADING_H } from '../../components/disc-heading'
import { useOfflineSave } from '../../lib/offline-save-context'
import { useOnline } from '../../lib/use-online'
import SongPickerModal from '../../components/song-picker-modal'
import CollectionSongRow, { COLLECTION_ROW_H, type CollectionSong } from '../../components/collection-song-row'
import CollectionMenu, { CollectionHeaderActions, type MenuPos } from '../../components/collection-menu'
import { usePlayerActions } from '../../components/player'
import { useStartSong } from '../../components/use-start-song'
import { useToast } from '../../components/toast'

const noSubscribe = () => () => {}

const added = (n: number) => n === 0 ? 'already in your library' : n === 1 ? 'added 1 song to your library' : `added ${n} songs to your library`

/**
 * A shared song, album or playlist for a signed-in visitor: the library's
 * pop-up, rows, header play and ⋮ menu. Closing it goes to the library. Editing shows only on songs in their library.
 * Adds: the link's songs to the library, and for a playlist a copy of it.
 */
export default function SignedInShare({ token, info }: { token: string; info: ShareInfo }) {
    const router = useRouter()
    const queryClient = useQueryClient()
    const { showToast } = useToast()
    const online = useOnline()
    const { cachedIds } = useOfflineSave()
    const { play, playNow } = usePlayerActions()
    const startSong = useStartSong()
    const [menu, setMenu] = useState<MenuPos | null>(null)
    // The pop-up needs the document, which the server render doesn't have. It
    // mounts only in the browser, so its list measures itself on first mount.
    const inBrowser = useSyncExternalStore(noSubscribe, () => true, () => false)

    const library = useQuery({ queryKey: queryKeys.librarySongs, queryFn: fetchLibrarySongs })
    const libraryIds = useMemo(() => new Set((library.data ?? []).map(s => s.uuid)), [library.data])

    // A song link's song; null for an album or playlist.
    const songId = info.song_id
    const title = (songId ? info.properties?.trackName : info.name) ?? ''
    const songs: CollectionSong[] = useMemo(
        () => (info.song_id ? [{ ...info, song_id: info.song_id }] : info.songs ?? []).filter(s => s.properties).map(s => ({
            uuid: s.song_id, properties: s.properties, artwork_cached: s.artwork_cached, artwork_updated_at: s.artwork_updated_at,
        })),
        [info],
    )
    const sections = useMemo(() => {
        if (info.kind !== 'album') return null
        const { numbers, headings } = albumSections(songs)
        return { numbers, headings: { height: DISC_HEADING_H, byId: new Map([...headings].map(([id, h]) => [id, <DiscHeadingRow key={id} {...h} />])) } }
    }, [info.kind, songs])
    const byId = useMemo(() => new Map(songs.map(s => [s.uuid, s])), [songs])
    const source = useMemo(() => ({ label: title || 'Shared', href: `/share/${token}`, id: `share:${token}` }), [title, token])
    const missing = songs.filter(s => !libraryIds.has(s.uuid)).length

    const refreshLibrary = () => {
        void queryClient.invalidateQueries({ queryKey: queryKeys.library })
        void queryClient.invalidateQueries({ queryKey: queryKeys.librarySongs })
    }
    const addAll = useMutation({
        mutationFn: () => songId ? addToLibrary(songId).then(() => 1) : addSharedToLibrary(token),
        onSuccess: n => { showToast(added(n)); refreshLibrary() },
        onError: () => showToast('could not add to your library', true),
    })
    const savePlaylist = useMutation({
        mutationFn: () => saveSharedPlaylist(token),
        onSuccess: pl => {
            showToast(`saved as "${pl.name}"`)
            refreshLibrary()
            void queryClient.invalidateQueries({ queryKey: queryKeys.playlists })
        },
        onError: () => showToast('could not save the playlist', true),
    })

    function playAll() {
        // One shared song joins the queue as a tapped row does; a collection replaces it.
        if (songId) {
            const [s] = songs
            if (s?.properties) playNow({ uuid: s.uuid, properties: s.properties, artwork_cached: s.artwork_cached, artwork_updated_at: s.artwork_updated_at, source })
            return
        }
        const first = startSong(songs)
        if (!first?.properties) return
        const queue = songs.map(s => ({ uuid: s.uuid, properties: s.properties!, artwork_cached: s.artwork_cached, artwork_updated_at: s.artwork_updated_at, source }))
        play({ uuid: first.uuid, properties: first.properties, artwork_cached: first.artwork_cached, artwork_updated_at: first.artwork_updated_at, source }, queue, source)
    }

    const buttonClass = 'shrink-0 px-3 py-1 rounded-full text-xs border border-gray-200 dark:border-gray-700 hover:border-sky-500 hover:text-sky-500 disabled:opacity-40'
    return (
        <>
            {inBrowser && (
                <SongPickerModal
                    open
                    onClose={() => router.push(routes.library)}
                    title={title}
                    titleActions={<CollectionHeaderActions label={songId ? 'play' : undefined} onPlay={playAll} onMenu={setMenu} />}
                    toolbar={((library.isSuccess && missing > 0) || info.kind === 'playlist') && (
                        <>
                            {library.isSuccess && missing > 0 && (
                                <button type="button" data-testid="share-add-to-library" className={buttonClass}
                                    disabled={addAll.isPending} onClick={() => addAll.mutate()}>
                                    {songId ? 'Add to library' : info.kind === 'album' ? 'Add album to library' : 'Add all to library'}
                                </button>
                            )}
                            {info.kind === 'playlist' && (
                                <button type="button" data-testid="share-save-playlist" className={buttonClass}
                                    disabled={savePlaylist.isPending || savePlaylist.isSuccess} onClick={() => savePlaylist.mutate()}>
                                    {savePlaylist.isPending ? 'saving…' : savePlaylist.isSuccess ? 'saved to your playlists' : 'Save as my playlist'}
                                </button>
                            )}
                        </>
                    )}
                    // Rows wait for the library, so none claims to be missing from it too early.
                    songs={library.isPending ? [] : songs}
                    emptyState={library.isPending ? 'loading…' : 'no songs'}
                    testId="share-collection-modal"
                    rowHeight={COLLECTION_ROW_H}
                    headings={library.isPending ? undefined : sections?.headings}
                    renderSong={picked => {
                        const song = byId.get(picked.uuid)
                        if (!song) return null
                        return (
                            <CollectionSongRow
                                song={song}
                                source={source}
                                trackLabel={sections?.numbers.get(song.uuid)}
                                inLibrary={libraryIds.has(song.uuid)}
                                cached={cachedIds.has(song.uuid)}
                                online={online}
                                onRemove={refreshLibrary}
                            />
                        )
                    }}
                />
            )}
            {menu && (
                <CollectionMenu pos={menu} onClose={() => setMenu(null)} songs={songs} source={source} />
            )}
        </>
    )
}
