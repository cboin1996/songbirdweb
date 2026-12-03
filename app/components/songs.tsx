'use client'
import { useIsDesktop } from "../lib/use-is-desktop"
import { addSongToLibraryCache } from '../lib/library-cache'
import { Fragment, useEffect, useMemo, useRef, useState } from "react";

import { useQuery, useQueryClient } from "@tanstack/react-query";
import { DownloadedSong, LibraryEntry, downloadSongViaUrl, downloadSongToFile, addToLibrary, fetchLibrary, tagSong, toPlayableSong } from "../lib/data";
import { queryKeys } from "../lib/query-keys";
import { usePlayer } from "./player";
import { routes } from "../lib/routes";
import Song from "./song";
import Spinner from "./spinner";
import DiscHeadingRow from "./disc-heading";
import { albumSections } from "../lib/library-grouping";
import { trackKey } from "../lib/album-tracks";
import { FaX } from "react-icons/fa6";

/**
 * `trackList`: an album's tracks, numbered, in columns by disc, missing ones marked. The list follows what it is given, except while a
 * download is open on one of its rows.
 */
export default function Songs({ songs: initialSongs, label = 'iTunes Matches', trackList = false, source }: { songs: DownloadedSong[]; label?: string; trackList?: boolean; source?: { label: string; href: string; id: string } }) {
    const isDesktop = useIsDesktop()
    const noActiveIndex = -1
    const [songs, setSongs] = useState<DownloadedSong[]>(initialSongs)
    const [activeIndex, setActiveIndex] = useState(noActiveIndex)
    const [text, setText] = useState('')
    const [status, setStatus] = useState<'idle' | 'downloading' | 'tagging' | 'ready' | 'saving' | 'error'>('idle')
    const [errorMsg, setErrorMsg] = useState('')
    const [readySong, setReadySong] = useState<DownloadedSong | null>(null)
    const inputRef = useRef<HTMLInputElement>(null)
    // A row's click handler can outlive a refetch (Song ignores onClick changes);
    // a track list finds its row again by key when tapped.
    const songsRef = useRef(songs)
    useEffect(() => { songsRef.current = songs }, [songs])
    const { play, playNow, current, onLibraryAdd } = usePlayer()
    const queryClient = useQueryClient()
    const { data: libraryEntries = [] } = useQuery({
        queryKey: queryKeys.library,
        queryFn: fetchLibrary,
    })
    const libraryIds = useMemo(() => new Set(libraryEntries.map(e => e.song_id)), [libraryEntries])

    // "Show more" hands in a longer list: append its new tail, keeping the rows
    // already shown (and any download made from them) as they are.
    useEffect(() => {
        if (trackList) {
            if (activeIndex === noActiveIndex) setSongs(initialSongs)
            return
        }
        setSongs(prev => initialSongs.length > prev.length ? [...prev, ...initialSongs.slice(prev.length)] : prev)
    }, [initialSongs, trackList, activeIndex])

    useEffect(() => {
        if (activeIndex !== noActiveIndex && status === 'idle') {
            setTimeout(() => inputRef.current?.focus(), 50)
        }
    }, [activeIndex, status])

    const activeSong = activeIndex !== noActiveIndex ? songs[activeIndex] : undefined
    const isDownloading = status === 'downloading' || status === 'tagging' || status === 'saving'

    function dismiss() {
        setActiveIndex(noActiveIndex)
        setText('')
        setStatus('idle')
        setErrorMsg('')
        setReadySong(null)
    }

    async function handleAddToLibrary() {
        if (!readySong?.songId) return
        setStatus('saving')
        try {
            await addToLibrary(readySong.songId)
            addSongToLibraryCache(queryClient, { uuid: readySong.songId!, properties: readySong.properties })
            queryClient.invalidateQueries({ queryKey: ['index-search'] })
            onLibraryAdd({ uuid: readySong.songId!, properties: readySong.properties })
            dismiss()
        } catch {
            setStatus('error')
            setErrorMsg('could not add to library')
        }
    }

    async function handleDeviceDownload() {
        if (!readySong?.songId) return
        setStatus('saving')
        try {
            await downloadSongToFile(readySong.songId, readySong.properties.trackName, readySong.properties.artistName)
            dismiss()
        } catch {
            setStatus('error'); setErrorMsg('file download failed')
        }
    }

    async function handleSongDownload(e: React.FormEvent) {
        e.preventDefault()
        const song = songs[activeIndex]
        if (!song || !text.trim()) return
        setStatus('downloading')
        setErrorMsg('')
        try {
            const result = await downloadSongViaUrl(text, false)
            if (!result || result.song_ids.length === 0) {
                setStatus('error'); setErrorMsg('download failed'); return
            }
            const songId = result.song_ids[0]
            if (result.cached) {
                const existing = songs.find(s => s.songId === songId) ?? { ...song, songId }
                setReadySong(existing)
                queryClient.invalidateQueries({ queryKey: ['index-search'] })
                setStatus('ready')
                return
            }
            setStatus('tagging')
            const tagged = await tagSong(songId, song.properties)
            if (!tagged) { setStatus('error'); setErrorMsg('tagging failed'); return }
            const updated = { ...song, songId }
            setSongs(prev => prev.map((s, i) => i === activeIndex ? updated : s))
            setReadySong(updated)
            queryClient.invalidateQueries({ queryKey: ['index-search'] })
            // An album's page re-checks what it has and what is still missing.
            queryClient.invalidateQueries({ queryKey: ['album-catalog'] })
            queryClient.invalidateQueries({ queryKey: ['album-missing'] })
            setStatus('ready')
        } catch {
            setStatus('error'); setErrorMsg('download failed')
        }
    }

    const discs = useMemo(
        () => trackList ? albumSections(songs.map(s => ({ uuid: trackKey(s), properties: s.properties }))).headings : null,
        [songs, trackList],
    )

    function renderRow(song: DownloadedSong) {
                        const globalIndex = songs.indexOf(song)
                        const key = trackList ? trackKey(song) : String(globalIndex)
                        const inLibrary = song.songId ? libraryIds.has(song.songId) : false
                        const row = (
                            <Song
                                song={song}
                                selected={song.songId ? current?.uuid === song.songId : activeIndex === globalIndex}
                                onClick={() => {
                                    if (song.songId) {
                                        const here = typeof window !== 'undefined'
                                            ? window.location.pathname + window.location.search
                                            : routes.download
                                        const ctx = source ?? { label: 'Downloads', href: here, id: 'downloads' }
                                        playNow(toPlayableSong(song, ctx))
                                    } else {
                                        setActiveIndex(trackList ? songsRef.current.findIndex(s => trackKey(s) === key) : globalIndex)
                                        setStatus('idle')
                                        setErrorMsg('')
                                        setReadySong(null)
                                    }
                                }}
                                inLibrary={inLibrary}
                                isPrivate={!!song.owner_id}
                                showSource={true}
                                compact={trackList || !isDesktop}
                                queueStyle={trackList}
                                rank={trackList ? song.properties.trackNumber || '' : undefined}
                            />
                        )
                        if (!trackList) return <Fragment key={key}>{row}</Fragment>
                        return (
                            <div key={key} data-testid="album-track" className="flex items-center gap-2 break-inside-avoid">
                                <div className={`flex-1 min-w-0 ${song.songId ? '' : 'opacity-60'}`}>{row}</div>
                                {!song.songId && <span data-testid="track-tag" className="shrink-0 pr-2 text-xs text-amber-500">missing</span>}
                            </div>
                        )
    }

    function renderSection(sectionSongs: DownloadedSong[], label: string) {
        if (sectionSongs.length === 0) return null
        return (
            <div className="py-2">
                <p className="text-gray-400 text-sm pb-2">{label}</p>
                <div className={isDesktop
                    ? "grid grid-cols-2 lg:grid-cols-3 2xl:grid-cols-4 gap-2 md:gap-6"
                    : "flex flex-col"
                }>
                    {sectionSongs.map(renderRow)}
                </div>
            </div>
        )
    }

    // Each disc fills down its columns, so the numbers read like a record sleeve.
    function renderDiscs() {
        const groups: DownloadedSong[][] = []
        for (const song of songs) {
            if (groups.length === 0 || discs?.get(trackKey(song))) groups.push([])
            groups[groups.length - 1].push(song)
        }
        return (
            <div data-testid="album-tracks" className="py-2">
                {groups.map(group => {
                    const heading = discs?.get(trackKey(group[0]))
                    return (
                        <Fragment key={trackKey(group[0])}>
                            {heading?.disc && <DiscHeadingRow disc={heading.disc} count={heading.count} />}
                            <div className="columns-1 lg:columns-2 2xl:columns-3 gap-6">{group.map(renderRow)}</div>
                        </Fragment>
                    )
                })}
            </div>
        )
    }

    return (
        <div className={activeSong ? 'pb-24' : ''}>
            {songs.length === 0
                ? <p>no songs found.</p>
                : trackList ? renderDiscs() : renderSection(songs, label)
            }

            {activeSong && (
                <div className="fixed left-0 right-0 z-[55] bg-surface border-t border-gray-200 dark:border-gray-700 shadow-2xl" style={{ bottom: 'var(--player-bar-h, 0px)' }}>
                    {status === 'ready' ? (
                        <div className="flex items-center gap-3 px-4 py-3">
                            <button type="button" onClick={dismiss} className="text-gray-400 hover:text-gray-600 dark:hover:text-gray-300 shrink-0 transition-colors p-2 -m-1 touch-manipulation">
                                <FaX size={11} />
                            </button>
                            <div className="min-w-0 flex-1">
                                <p className="text-sm font-medium truncate">{activeSong.properties.trackName}</p>
                                <p className="text-xs text-gray-400">ready — what would you like to do?</p>
                            </div>
                            <button
                                onClick={handleAddToLibrary}
                                className="text-sm px-3 py-1.5 bg-sky-500 text-white rounded-lg hover:bg-sky-600 transition-colors shrink-0"
                            >
                                add to library
                            </button>
                            <button
                                onClick={handleDeviceDownload}
                                className="text-sm px-3 py-1.5 border border-gray-200 dark:border-gray-700 rounded-lg hover:bg-gray-50 dark:hover:bg-gray-800 transition-colors shrink-0"
                            >
                                download file
                            </button>
                        </div>
                    ) : (
                        <form onSubmit={handleSongDownload} className="flex items-center gap-3 px-4 py-3">
                            <button type="button" onClick={dismiss} className="text-gray-400 hover:text-gray-600 dark:hover:text-gray-300 shrink-0 transition-colors p-2 -m-1 touch-manipulation">
                                <FaX size={11} />
                            </button>
                            <div className="min-w-0 hidden sm:block shrink-0 w-40">
                                <p className="text-sm font-medium truncate">{activeSong.properties.trackName}</p>
                                <p className="text-xs text-gray-400 truncate">{activeSong.properties.artistName}</p>
                            </div>
                            <input
                                ref={inputRef}
                                type="url"
                                placeholder="paste audio url…"
                                value={text}
                                disabled={isDownloading}
                                onChange={e => { setText(e.target.value); if (status === 'error') { setStatus('idle'); setErrorMsg('') } }}
                                className="flex-1 text-base md:text-sm border border-gray-200 dark:border-gray-700 rounded-lg px-3 py-1.5 bg-transparent focus:outline-none focus:ring-1 focus:ring-sky-500 min-w-0 disabled:opacity-50"
                            />
                            {isDownloading ? (
                                <div className="flex items-center gap-2 shrink-0">
                                    <Spinner />
                                    <span className="text-xs text-gray-400">
                                        {status === 'tagging' ? 'tagging…' : status === 'saving' ? 'saving…' : 'downloading…'}
                                    </span>
                                </div>
                            ) : status === 'error' ? (
                                <div className="flex items-center gap-2 shrink-0">
                                    <span className="text-xs text-red-500">{errorMsg}</span>
                                    <button type="submit" className="text-xs px-3 py-1.5 bg-red-500 text-white rounded-lg hover:bg-red-600 transition-colors">
                                        retry
                                    </button>
                                </div>
                            ) : (
                                <button
                                    type="submit"
                                    disabled={!text}
                                    className="text-sm px-3 py-1.5 bg-sky-500 text-white rounded-lg disabled:opacity-40 disabled:cursor-not-allowed hover:bg-sky-600 transition-colors shrink-0"
                                >
                                    download
                                </button>
                            )}
                        </form>
                    )}
                </div>
            )}
        </div>
    )
}
