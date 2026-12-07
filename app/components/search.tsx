'use client'
import { useIsDesktop } from "../lib/use-is-desktop"
import { useSearchParams, useRouter, usePathname } from "next/navigation"
import { useCallback, useEffect, useMemo, useRef, useState } from "react"
import { useQuery, useQueryClient, keepPreviousData } from "@tanstack/react-query"
import { FaSearch, FaTimes } from 'react-icons/fa'
import { routes } from '../lib/routes'
import { fetchPropertiesFromIndex, fetchLibrary, fetchLidarrEnabled, DownloadedSong, toPlayableSong } from '../lib/data'
import { useDebouncedValue } from '../lib/use-debounce'
import { queryKeys } from '../lib/query-keys'
import { usePlayer } from './player'
import Song from './song'
import ServerAlbums, { ResultActions, ShowMore } from './server-albums'
import { buttonClass } from './button'
import { SERVER_MAX, canShowMore, nextLimit } from '../lib/show-more'

const INSTANT_SONGS = 6

// 'request' asks Lidarr for a whole album; shown only when the API has Lidarr on.
const MODES = ['song', 'album', 'url', 'request'] as const
type Mode = typeof MODES[number]
const MODE_ROUTES: Record<Mode, string> = {
    song: routes.downloadSong,
    album: routes.downloadAlbum,
    url: routes.downloadUrl,
    request: routes.downloadRequest,
}
function modeRoute(m: Mode) { return MODE_ROUTES[m] }

const PLACEHOLDERS: Record<Mode, string> = {
    song: 'search by song name…',
    album: 'search by album name…',
    url: 'paste a youtube, soundcloud, or vimeo url…',
    request: 'search an album, or paste its MusicBrainz link…',
}

export default function Search() {
    const searchParams = useSearchParams()
    const pathname = usePathname()
    const router = useRouter()
    const inputRef = useRef<HTMLInputElement>(null)
    const queryClient = useQueryClient()

    const isDesktop = useIsDesktop()

    const [text, setText] = useState(searchParams.get('query') ?? '')
    const [mode, setMode] = useState<Mode>(MODES.find(m => MODE_ROUTES[m] === pathname) ?? (searchParams.get('mode') as Mode) ?? 'song')
    // A navigation (a link, Back, Forward) brings its own words and mode. An
    // iTunes album lookup carries an id as its query, so the box keeps the words.
    const [seenPath, setSeenPath] = useState(pathname)
    if (pathname !== seenPath) {
        setSeenPath(pathname)
        if (!searchParams.get('lookup')) {
            const q = searchParams.get('query') ?? ''
            if (q !== text.trim()) setText(q)
            const routed = MODES.find(m => MODE_ROUTES[m] === pathname)
            setMode(routed ?? (searchParams.get('mode') as Mode) ?? 'song')
        }
    }
    const debouncedText = useDebouncedValue(text, 300)
    const { data: lidarrOn = false } = useQuery({
        queryKey: queryKeys.lidarrEnabled,
        queryFn: fetchLidarrEnabled,
        staleTime: 5 * 60_000,
        retry: false,
    })
    const modes = MODES.filter(m => m !== 'request' || lidarrOn)
    const { playNow, current } = usePlayer()

    // "Show more" belongs to the query it was pressed on, so a new query starts
    // at the small limit without first asking for the old one.
    const [more, setMore] = useState({ query: '', limit: INSTANT_SONGS })
    const indexLimit = more.query === debouncedText ? more.limit : INSTANT_SONGS
    const { data: indexResults = [], isFetching: indexFetching } = useQuery({
        queryKey: ['index-search', debouncedText, indexLimit],
        queryFn: () => fetchPropertiesFromIndex(debouncedText, indexLimit),
        enabled: mode === 'song' && debouncedText.trim().length >= 1,
        placeholderData: keepPreviousData,
        retry: false,
    })

    const { data: libraryEntries = [] } = useQuery({
        queryKey: queryKeys.library,
        queryFn: fetchLibrary,
    })
    const libraryIds = useMemo(() => new Set(libraryEntries.map(e => e.song_id)), [libraryEntries])

    const showResults = mode === 'song' && text.trim().length >= 1
    const debounceSettled = text.trim() === debouncedText.trim()
    const internalResults: DownloadedSong[] = showResults ? (indexResults ?? []) : []
    const openAlbumId = searchParams.get('album')
    // An opened album, on songbird or only on iTunes, has the page to itself.
    const showAlbums = mode === 'album' && text.trim().length >= 1 && !openAlbumId && !searchParams.get('lookup')

    function searchItunes() {
        inputRef.current?.form?.requestSubmit()
    }

    function openServerAlbum(albumId: string) {
        const params = new URLSearchParams(searchParams)
        params.delete('limit')
        params.set('mode', 'album')
        params.set('query', text.trim())
        params.delete('itunes')
        params.set('album', albumId)
        router.push(`${routes.downloadAlbum}?${params.toString()}`)
    }

    const itunesVisible = pathname !== routes.download

    function handleSubmit(e: React.FormEvent) {
        e.preventDefault()
        const params = new URLSearchParams(searchParams)
        params.delete('lookup')
        params.delete('album')
        params.delete('itunes')
        params.delete('limit')
        if (text.trim()) {
            params.set('query', text.trim())
            params.set('mode', mode)
        } else {
            params.delete('query')
            params.delete('mode')
        }
        router.push(`${modeRoute(mode)}?${params.toString()}`)
    }

    // Cleared text must not flash the old rows; stale, so the same words search again.
    function emptyInstantResults() {
        queryClient.setQueryData(['index-search', debouncedText, indexLimit], [], { updatedAt: 0 })
    }

    function handleChange(v: string) {
        setText(v)
        // Request results come from Lidarr on submit; the page under the box
        // lists the user's requests, so typing leaves the URL alone.
        if (mode === 'request') {
            if (!v.trim() && searchParams.get('query')) router.replace(routes.downloadRequest)
            return
        }
        if (!v) {
            emptyInstantResults()
        }
        const params = new URLSearchParams(searchParams)
        params.delete('album')
        params.delete('itunes')
        if (v.trim()) {
            params.set('query', v.trim())
        } else {
            params.delete('query')
        }
        params.set('mode', mode)
        const url = `${routes.download}?${params.toString()}`
        // Typing on the download page itself only changes the URL text: no server
        // round trip per keystroke. From another page it is a real navigation.
        if (pathname === routes.download) window.history.replaceState(null, '', url)
        else router.replace(url)
    }

    function handleModeChange(m: Mode) {
        setMode(m)
        setText('')
        emptyInstantResults()
        const params = new URLSearchParams(searchParams)
        params.delete('query')
        params.delete('lookup')
        params.delete('limit')
        params.delete('album')
        params.delete('itunes')
        params.set('mode', m)
        router.replace(`${modeRoute(m)}?${params.toString()}`)
    }

    const handleSongClick = useCallback((song: DownloadedSong) => {
        if (song.songId) {
            const ctx = { label: 'Downloads', href: routes.download, id: 'downloads' }
            playNow(toPlayableSong(song, ctx))
        }
    }, [playNow])

    return (
        <>
            <form onSubmit={handleSubmit} className="sticky top-11 z-40 bg-[var(--background)]/90 backdrop-blur-md frosted-bar border-b border-gray-100 dark:border-gray-800 px-2">
                <div className="flex flex-wrap gap-2 py-3 items-center">
                    {modes.map(m => (
                        <button
                            key={m}
                            type="button"
                            onClick={() => handleModeChange(m)}
                            className={`px-3 py-1 rounded-full text-sm transition-colors ${
                                mode === m ? 'bg-sky-500 text-white' : 'text-gray-400 hover:text-sky-500'
                            }`}
                        >
                            {m}
                        </button>
                    ))}
                    <span className="text-gray-200 dark:text-gray-700 self-center px-1">·</span>
                    <div className="relative flex items-center flex-1 min-w-48 max-w-sm">
                        <FaSearch size={11} className="absolute left-3 text-gray-400 pointer-events-none" />
                        <input
                            ref={inputRef}
                            data-testid="download-search"
                            data-mode={mode}
                            type={mode === 'url' ? 'url' : 'text'}
                            value={text}
                            onChange={e => handleChange(e.target.value)}
                            onKeyDown={e => { if (e.key === 'Escape' && text) { handleChange(''); e.preventDefault() } }}
                            placeholder={PLACEHOLDERS[mode]}
                            className="w-full pl-8 pr-8 py-1.5 rounded-lg text-base md:text-sm bg-gray-100 dark:bg-gray-900 text-gray-800 dark:text-gray-200 placeholder-gray-400 outline-none focus:ring-2 focus:ring-sky-500 invalid:ring-2 invalid:ring-red-500"
                        />
                        {text && (
                            <button
                                type="button"
                                onClick={() => { handleChange(''); inputRef.current?.focus() }}
                                className="absolute right-0 p-2 text-gray-400 hover:text-gray-600 dark:hover:text-gray-300 transition-colors touch-manipulation"
                            >
                                <FaTimes size={11} />
                            </button>
                        )}
                    </div>
                    <button
                        type="submit"
                        disabled={!text.trim()}
                        className="px-3 py-1.5 rounded-lg text-sm bg-sky-500 text-white disabled:opacity-40 disabled:cursor-not-allowed hover:bg-sky-600 transition-colors shrink-0"
                    >
                        {mode === 'url' ? 'download' : 'search'}
                    </button>
                </div>
            </form>
            {showResults && (internalResults.length > 0 ? (
                <div data-testid="instant-results" className="px-2 pb-3">
                    <p className="text-gray-400 text-sm pb-2">{"On Songbird"}</p>
                    <div className={isDesktop ? "grid grid-cols-2 lg:grid-cols-3 2xl:grid-cols-4 gap-6" : "flex flex-col"}>
                        {internalResults.map(song => (
                            <Song
                                key={song.songId}
                                song={song}
                                selected={song.songId ? current?.uuid === song.songId : false}
                                onClick={() => handleSongClick(song)}
                                inLibrary={song.songId ? libraryIds.has(song.songId) : false}
                                isPrivate={!!song.owner_id}
                                showSource={true}
                                compact={!isDesktop}
                            />
                        ))}
                    </div>
                    <ResultActions>
                        {debounceSettled && canShowMore(internalResults.length, indexLimit, SERVER_MAX) && (
                            <ShowMore loading={indexFetching} onClick={() => setMore({ query: debouncedText, limit: nextLimit(indexLimit, SERVER_MAX) })} />
                        )}
                        {!itunesVisible && (
                            <button
                                type="button"
                                onClick={searchItunes}
                                className={`${buttonClass()} mt-2 min-w-0 truncate`}
                            >
                                {`search iTunes for "${text.trim()}"`}
                            </button>
                        )}
                    </ResultActions>
                </div>
            ) : !itunesVisible && debounceSettled && !indexFetching ? (
                <div className="px-2 pb-3">
                    <p className="text-gray-400 text-sm pb-2">{"On Songbird"}</p>
                    <p className="text-gray-400 text-sm pb-2">no songs on songbird yet</p>
                    <button
                        type="button"
                        onClick={searchItunes}
                        className={`${buttonClass()} mt-2 max-w-full truncate block`}
                    >
                        {`search iTunes for "${text.trim()}"`}
                    </button>
                </div>
            ) : null)}
            {showAlbums && (
                <div data-testid="album-results" className="px-2 pb-3">
                    <p className="text-gray-400 text-sm pb-2">{"On Songbird"}</p>
                    <ServerAlbums
                        query={debouncedText}
                        onOpen={a => openServerAlbum(a.id)}
                        action={!itunesVisible && debounceSettled && (
                            <button
                                type="button"
                                onClick={searchItunes}
                                className={`${buttonClass()} mt-2 min-w-0 truncate`}
                            >
                                {`search iTunes for "${text.trim()}"`}
                            </button>
                        )}
                    />
                </div>
            )}
        </>
    )
}
