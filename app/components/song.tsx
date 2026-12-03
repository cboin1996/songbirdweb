'use client'
import { LONG_PRESS_MS } from '../lib/long-press'
import { addSongToLibraryCache, removeSongFromLibraryCache } from '../lib/library-cache'
import { memo, useRef, useState, useEffect } from "react";
import { useRouter, usePathname } from "next/navigation";
import { createPortal } from "react-dom";
import { useQueryClient } from "@tanstack/react-query";
import { copyText, shareUrl } from "../lib/clipboard";
import { addToLibrary, removeFromLibrary, downloadSongToFile, createShareToken, DownloadedSong, songArtworkUrl, artworkUrl, addSongToPlaylist, addServerOfflineSong, removeServerOfflineSong } from "../lib/data";
import { queryKeys } from "../lib/query-keys";
import { cacheSong, uncacheSong } from "../lib/offline";
import { FaBookmark, FaPause, FaPlay, FaRegBookmark, FaEllipsisV, FaLock, FaCloudDownloadAlt } from "react-icons/fa";
import { MdCloudOff } from "react-icons/md";
import Image from "next/image";
import { usePlayerActions, usePlayerSelector, usePlayerStateNow } from "./player";
import { isCurrentSelector } from "../lib/player-store";
import { useRenderCount } from "../lib/perf";
import { useToast } from "./toast";
import { routes, editSongRoute } from "../lib/routes";
import { useUser } from "../lib/user-context";
import { useOnline } from "../lib/use-online";
import CommunityBadge from "./community-badge";

function SongInner({ song, selected, onClick, inLibrary: initialInLibrary, cachedOffline: initialCachedOffline, onRemove, onCacheChange, compact, rank, isPrivate, playlists, onPlaylistAdd, selectMode, isSelected, onSelect, onLongPress, showSource, hasDraft, isEligible, unsavedOffline, queueStyle }: {
    song: DownloadedSong,
    selected: boolean,
    onClick: (e?: React.MouseEvent) => void,
    inLibrary: boolean,
    cachedOffline?: boolean,
    onRemove?: () => void,
    onCacheChange?: (songId: string, cached: boolean) => void,
    compact?: boolean,
    // A list position or track number shown left of the art.
    rank?: number | string,
    isPrivate?: boolean,
    playlists?: { id: string; name: string }[],
    onPlaylistAdd?: () => void,
    selectMode?: boolean,
    isSelected?: boolean,
    onSelect?: (songId: string, shiftKey?: boolean) => void,
    onLongPress?: (songId: string, pos: { clientX: number; clientY: number }) => void,
    showSource?: boolean,
    hasDraft?: boolean,
    isEligible?: boolean,
    // Offline, a song that is listed but not saved on this device: dimmed, with the cloud-off icon.
    unsavedOffline?: boolean,
    // With compact: drawn like a queue row, for the album and playlist pop-ups.
    queueStyle?: boolean,
}) {
    useRenderCount('row')
    const { isAdmin } = useUser()
    const online = useOnline()
    const router = useRouter()
    const [inLibrary, setInLibrary] = useState(initialInLibrary)
    useEffect(() => { setInLibrary(initialInLibrary) }, [initialInLibrary])
    const [libraryPending, setLibraryPending] = useState(false)
    const [copied, setCopied] = useState(false)
    const [offlineCached, setOfflineCached] = useState(initialCachedOffline ?? false)
    useEffect(() => { setOfflineCached(initialCachedOffline ?? false) }, [initialCachedOffline])
    const [offlinePending, setOfflinePending] = useState(false)
    const [offlineProgress, setOfflineProgress] = useState(0)
    const [kebabOpen, setKebabOpen] = useState(false)
    const [kebabPos, setKebabPos] = useState({ top: 0, right: 0 })
    const [playlistPickerOpen, setPlaylistPickerOpen] = useState(false)
    const kebabRef = useRef<HTMLButtonElement>(null)
    const longPressTimer = useRef<ReturnType<typeof setTimeout> | null>(null)
    const kebabJustClosed = useRef(false)
    // Only "is my song current" re-renders a row; whether it plays is read on a tap.
    const { pause, resume, queueSongs, onLibraryAdd, onLibraryRemove } = usePlayerActions()
    const playerNow = usePlayerStateNow()
    const isCurrentSong = usePlayerSelector(isCurrentSelector(song.songId))
    // Only the current queue-style row listens to play and pause.
    const showPause = usePlayerSelector(s => !!queueStyle && isCurrentSong && s.isPlaying)
    const { showToast } = useToast()
    const queryClient = useQueryClient()
    const pathname = usePathname()
    function pageSource() {
        const href = typeof window !== 'undefined' ? window.location.pathname + window.location.search : pathname
        return pathname.includes(routes.explore) ? { label: 'Explore', href, id: 'explore' }
            : pathname.includes(routes.download) ? { label: 'Downloads', href, id: 'downloads' }
            : { label: 'Library', href, id: 'library' }
    }
    // The local copy failing falls back to the remote art; that failing too (offline, nothing
    // stored) leaves the stand-in, never an empty box.
    const [artworkFailed, setArtworkFailed] = useState(false)
    const [remoteFailed, setRemoteFailed] = useState(false)
    useEffect(() => { setArtworkFailed(false); setRemoteFailed(false) }, [song.songId])
    const onArtError = () => {
        // Only a local copy has a fallback; any other source failing leaves the stand-in.
        if (song.artworkCached && song.songId && !artworkFailed) setArtworkFailed(true)
        else setRemoteFailed(true)
    }

    const artSrc = (size: number): string | null => {
        if (remoteFailed) return null
        if (artworkFailed) return song.properties?.artworkUrl100 ? artworkUrl(song.properties.artworkUrl100, size) : null
        return songArtworkUrl(song.songId, song.artworkCached, song.properties?.artworkUrl100, size, song.artworkUpdatedAt)
    }

    async function handleLibraryToggle(e: React.MouseEvent) {
        e.stopPropagation()
        if (!song.songId || libraryPending) return
        setLibraryPending(true)
        try {
            if (inLibrary) await removeFromLibrary(song.songId)
            else await addToLibrary(song.songId)
            setInLibrary(prev => !prev)
            if (inLibrary) removeSongFromLibraryCache(queryClient, song.songId)
            else addSongToLibraryCache(queryClient, { uuid: song.songId, properties: song.properties, artwork_cached: song.artworkCached, artwork_updated_at: song.artworkUpdatedAt })
            if (inLibrary) {
                onRemove?.()
                onLibraryRemove(song.songId!)
                if (offlineCached) {
                    uncacheSong(song.songId).catch(() => {})
                    setOfflineCached(false)
                    onCacheChange?.(song.songId, false)
                }
            } else {
                onLibraryAdd({ uuid: song.songId!, properties: song.properties, artwork_cached: song.artworkCached, artwork_updated_at: song.artworkUpdatedAt })
            }
        } catch {
            showToast(inLibrary ? 'could not remove from library, try again' : 'could not add to library, try again', true)
        }
        setLibraryPending(false)
    }

    // The menu is placed from the button's position when it opens; a scroll (page or any list) moves the row away.
    useEffect(() => {
        if (!kebabOpen) return
        const close = () => closeKebab()
        document.addEventListener('scroll', close, true)
        return () => document.removeEventListener('scroll', close, true)
        // closeKebab only sets state and a ref
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [kebabOpen])

    function closeKebab() {
        setKebabOpen(false)
        kebabJustClosed.current = true
        setTimeout(() => { kebabJustClosed.current = false }, 400)
    }

    function handleCardClick(e?: React.MouseEvent) {
        if (kebabJustClosed.current) return
        if (selectMode) {
            if (song.songId && onSelect) onSelect(song.songId, e?.shiftKey)
            return
        }
        if (song.songId && isCurrentSong) {
            if (playerNow().isPlaying) pause()
            else resume()
        } else {
            onClick(e)
        }
    }

    function handleTouchStart(e: React.TouchEvent) {
        if (!song.songId || !onLongPress) return
        const clientX = e.touches[0]?.clientX ?? 0
        const clientY = e.touches[0]?.clientY ?? 0
        longPressTimer.current = setTimeout(() => {
            longPressTimer.current = null
            onLongPress(song.songId!, { clientX, clientY })
        }, LONG_PRESS_MS)
    }

    function cancelLongPress() {
        if (longPressTimer.current) {
            clearTimeout(longPressTimer.current)
            longPressTimer.current = null
        }
    }


    async function handleOfflineToggle() {
        if (!song.songId || offlinePending) return
        setOfflinePending(true)
        setOfflineProgress(0)
        try {
            if (offlineCached) {
                await removeServerOfflineSong(song.songId)
                await uncacheSong(song.songId)
                setOfflineCached(false)
                onCacheChange?.(song.songId, false)
            } else {
                await cacheSong(song.songId, (pct) => setOfflineProgress(pct))
                try {
                    await addServerOfflineSong(song.songId)
                } catch {
                    await uncacheSong(song.songId)
                    showToast('could not save offline, try again', true)
                    setOfflinePending(false)
                    return
                }
                setOfflineCached(true)
                onCacheChange?.(song.songId, true)
            }
        } catch {
            showToast(offlineCached ? 'could not remove offline, try again' : 'could not save offline, try again', true)
        }
        setOfflinePending(false)
    }

    async function handleShare() {
        if (!song.songId) return
        try {
            const result = await createShareToken(song.songId)
            await copyText(shareUrl(result.token))
            setCopied(true)
            setTimeout(() => setCopied(false), 2000)
        } catch {
            showToast('failed to create share link', true)
        }
    }

    async function handleDownload() {
        if (!song.songId) return
        try {
            await downloadSongToFile(song.songId, song.properties.trackName, song.properties.artistName)
        } catch {
            showToast('download failed, try again', true)
        }
    }

    function openEditor() {
        router.push(editSongRoute(song.songId!))
    }

    function openKebabAt(rect: DOMRect) {
        const menuWidth = 155
        const rightEdge = window.innerWidth - rect.right
        setKebabPos({
            top: rect.bottom + 4,
            right: Math.max(0, Math.min(rightEdge, window.innerWidth - menuWidth - 4)),
        })
        setKebabOpen(o => !o)
    }

    function openKebab(e: React.MouseEvent | React.TouchEvent) {
        e.stopPropagation()
        const rect = kebabRef.current?.getBoundingClientRect()
        if (rect) openKebabAt(rect)
    }

    function handleContextMenu(e: React.MouseEvent) {
        // On touch-only devices, long-press fires both contextmenu and our
        // long-press → bulk-select handler. Skip the kebab pop-up so it
        // doesn't fight with select mode; users tap the kebab icon instead.
        if (typeof window !== 'undefined' && window.matchMedia('(hover: none) and (pointer: coarse)').matches) {
            e.preventDefault()
            return
        }
        if (!song.songId) return
        e.preventDefault()
        e.stopPropagation()
        const menuWidth = 155
        const rightEdge = window.innerWidth - e.clientX
        setKebabPos({
            top: e.clientY + 4,
            right: Math.max(0, Math.min(rightEdge, window.innerWidth - menuWidth - 4)),
        })
        setKebabOpen(true)
    }

    const kebabDropdown = kebabOpen && typeof document !== 'undefined' ? createPortal(
        <>
            {/* Above the album and playlist pop-ups (z-80), whose rows have this menu too. */}
            <div className="fixed inset-0 z-[85]" onClick={() => setKebabOpen(false)} />
            <div
                data-testid="song-kebab-menu"
                className="fixed z-[90] bg-surface border border-gray-200 dark:border-gray-700 rounded-xl shadow-xl py-1"
                style={{ top: kebabPos.top, right: kebabPos.right }}
                onClick={e => e.stopPropagation()}
            >
                <button onClick={() => { closeKebab(); handleDownload() }}
                    disabled={!online}
                    className="whitespace-nowrap block w-full text-left px-3 py-2 text-sm hover:bg-gray-100 dark:hover:bg-gray-700 active:bg-gray-100 dark:active:bg-gray-700 disabled:opacity-40 disabled:cursor-not-allowed touch-manipulation">
                    Download
                </button>
                {(['next', 'last'] as const).map(position => (
                    <button key={position} onClick={() => { closeKebab(); queueSongs([{ uuid: song.songId!, properties: song.properties, artwork_cached: song.artworkCached, artwork_updated_at: song.artworkUpdatedAt, source: pageSource() }], position) }}
                        disabled={isCurrentSong}
                        className="whitespace-nowrap block w-full text-left px-3 py-2 text-sm hover:bg-gray-100 dark:hover:bg-gray-700 active:bg-gray-100 dark:active:bg-gray-700 disabled:opacity-40 disabled:cursor-not-allowed touch-manipulation">
                        {position === 'next' ? 'Play next' : 'Play last'}
                    </button>
                ))}
                <button onClick={() => { handleShare() }}
                    disabled={!online}
                    className="whitespace-nowrap block w-full text-left px-3 py-2 text-sm hover:bg-gray-100 dark:hover:bg-gray-700 active:bg-gray-100 dark:active:bg-gray-700 disabled:opacity-40 disabled:cursor-not-allowed touch-manipulation">
                    {copied ? 'Link copied!' : 'Copy share link'}
                </button>
                {inLibrary && (
                    <button onClick={() => { closeKebab(); handleOfflineToggle() }}
                        disabled={offlinePending || (!online && !offlineCached)}
                        className="whitespace-nowrap block w-full text-left px-3 py-2 text-sm hover:bg-gray-100 dark:hover:bg-gray-700 active:bg-gray-100 dark:active:bg-gray-700 disabled:opacity-40 disabled:cursor-not-allowed touch-manipulation">
                        {offlinePending
                            ? `Saving… ${offlineProgress > 0 ? Math.round(offlineProgress * 100) + '%' : ''}`
                            : offlineCached ? 'Remove offline copy' : 'Save offline'}
                    </button>
                )}
                {inLibrary && playlists && playlists.length > 0 && (
                    <>
                        <div className="my-1 border-t border-gray-100 dark:border-gray-700" />
                        <button
                            onClick={() => setPlaylistPickerOpen(o => !o)}
                            className="whitespace-nowrap block w-full text-left px-3 py-2 text-sm hover:bg-gray-100 dark:hover:bg-gray-700 active:bg-gray-100 dark:active:bg-gray-700 touch-manipulation flex items-center justify-between"
                        >
                            Add to playlist
                            <span className="text-gray-400 text-xs">{playlistPickerOpen ? '▲' : '▼'}</span>
                        </button>
                        {playlistPickerOpen && (
                            <div className="border-t border-gray-100 dark:border-gray-700">
                                {playlists.map(pl => (
                                    <button
                                        key={pl.id}
                                        onClick={async () => {
                                            if (!song.songId) return
                                            try {
                                                const result = await addSongToPlaylist(pl.id, song.songId)
                                                if (result === 'duplicate') showToast(`cannot add duplicate to playlist '${pl.name}'`, true)
                                                else { showToast(`added to ${pl.name}`); onPlaylistAdd?.() }
                                            } catch {
                                                showToast('failed to add to playlist', true)
                                            }
                                            setPlaylistPickerOpen(false)
                                            closeKebab()
                                        }}
                                        className="whitespace-nowrap block w-full text-left pl-5 pr-3 py-2 text-sm hover:bg-gray-100 dark:hover:bg-gray-700 overflow-hidden text-ellipsis text-gray-500 dark:text-gray-400 max-w-[200px]"
                                    >
                                        {pl.name}
                                    </button>
                                ))}
                            </div>
                        )}
                    </>
                )}
                {inLibrary && (<>
                    <div className="my-1 border-t border-gray-100 dark:border-gray-700" />
                    <button onClick={() => { closeKebab(); openEditor() }}
                        disabled={!online}
                        className={`whitespace-nowrap flex items-center justify-between w-full text-left px-3 py-2 text-sm hover:bg-gray-100 dark:hover:bg-gray-700 active:bg-gray-100 dark:active:bg-gray-700 disabled:opacity-40 disabled:cursor-not-allowed touch-manipulation ${hasDraft ? 'text-amber-500' : ''}`}>
                        Edit
                        {hasDraft && <span className="w-2 h-2 rounded-full bg-amber-400 shrink-0" />}
                    </button>
                </>)}
            </div>
        </>,
        document.body
    ) : null

    const iconSz = compact ? 12 : 15
    const artPx = queueStyle ? 36 : 48

    const kebabMenu = song.songId ? (
        <div onClick={e => e.stopPropagation()}>
            <button ref={kebabRef} data-testid="song-kebab" onClick={openKebab} title="More options" className={`cursor-pointer p-2 -m-1 touch-manipulation ${hasDraft ? 'text-amber-400 hover:text-amber-500' : 'text-gray-400 hover:text-sky-500 active:text-sky-500'}`}>
                <FaEllipsisV size={iconSz} />
            </button>
            {kebabDropdown}
        </div>
    ) : null

    const actions = (
        <div className={queueStyle ? 'flex items-center gap-3' : 'flex flex-col items-center gap-2'}>
            {queueStyle ? <div className="order-last">{kebabMenu}</div> : kebabMenu}
            {song.songId && (
                <button
                    data-testid="song-library-toggle"
                    onClick={handleLibraryToggle}
                    aria-disabled={libraryPending}
                    title={inLibrary ? 'Remove from library' : 'Add to library'}
                    className={`aria-disabled:opacity-40 cursor-pointer transition-colors p-2 -m-1 touch-manipulation ${inLibrary ? 'text-sky-500 hover:text-red-400' : 'text-gray-400 hover:text-sky-500'}`}
                >
                    {inLibrary
                        ? <FaBookmark size={iconSz} />
                        : <FaRegBookmark size={iconSz} />
                    }
                </button>
            )}
            {offlineCached && (
                <button onClick={handleOfflineToggle} title="Remove offline copy" className="text-sky-400 hover:text-red-400 transition-colors cursor-pointer p-2 -m-1 touch-manipulation">
                    <FaCloudDownloadAlt size={iconSz} />
                </button>
            )}
            {unsavedOffline && <MdCloudOff role="img" aria-label="not saved offline" size={iconSz} className="text-gray-400" />}
            {!song.songId && !queueStyle && (
                <span className="text-red-700 text-xs">!</span>
            )}
        </div>
    )

    const checkboxOverlay = selectMode ? (
        <div className="absolute top-2 left-2 z-10 pointer-events-none">
            <div className={`w-6 h-6 rounded-full border-2 flex items-center justify-center transition-colors ${isSelected ? 'bg-sky-500 border-sky-500' : 'border-gray-400 bg-white/80 dark:bg-gray-900/80'}`}>
                {isSelected && (
                    <svg viewBox="0 0 12 10" className="w-3 h-3 text-white" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                        <polyline points="1,5 4.5,9 11,1" />
                    </svg>
                )}
            </div>
        </div>
    ) : null

    if (compact) {
        return (
            <>
                <div
                    data-testid="song-card"
                    data-song-id={song.songId}
                    data-unsaved={unsavedOffline ? 'true' : undefined}
                    onClick={e => handleCardClick(e)}
                    onContextMenu={handleContextMenu}
                    role="button"
                    tabIndex={0}
                    onKeyDown={e => (e.key === 'Enter' || e.key === ' ') && handleCardClick()}
                    onTouchStart={handleTouchStart}
                    onTouchEnd={cancelLongPress}
                    onTouchMove={cancelLongPress}
                    className={`${unsavedOffline ? 'opacity-50 ' : ''}relative flex items-center gap-3 w-full text-left rounded-md transition-colors cursor-pointer touch-manipulation select-none ${queueStyle ? 'px-2 py-2 hover:bg-gray-50 dark:hover:bg-gray-800/50' : 'p-3 hover:bg-gray-100 dark:hover:bg-gray-900'} ${isSelected ? 'bg-sky-50 dark:bg-sky-950/30' : selected && !queueStyle ? 'bg-gray-100 dark:bg-gray-800' : ''}`}
                >
                    {checkboxOverlay}
                    {rank !== undefined && (
                        <span data-testid="song-rank" className={`text-gray-400 tabular-nums text-right shrink-0 ${queueStyle ? 'w-7 text-xs' : 'w-5 text-sm'} ${selectMode ? 'ml-7' : ''}`}>{rank}</span>
                    )}
                    <div className={`shrink-0 transition-all ${selectMode ? 'ml-7' : ''}`}>
                        {artSrc(200) ? (
                            <Image src={artSrc(200)!} alt="" width={artPx} height={artPx} className={queueStyle ? 'rounded w-9 h-9 object-cover' : 'rounded'} unoptimized={song.artworkCached && !artworkFailed} onError={onArtError} />
                        ) : (
                            <div className={`${queueStyle ? 'w-9 h-9 text-sm' : 'w-12 h-12 text-lg'} rounded bg-gray-100 dark:bg-gray-800 flex items-center justify-center`}>🎵</div>
                        )}
                    </div>
                    <div className="flex flex-col min-w-0 flex-1 gap-0.5">
                        <span data-testid="song-track-name" className={`${queueStyle ? 'text-sm' : 'text-base'} font-medium truncate flex items-center gap-1 ${isCurrentSong ? 'text-sky-500' : ''}`}>
                            {isPrivate && <FaLock size={10} className="text-gray-400 shrink-0" />}
                            <span className="truncate min-w-0">{song.properties.trackName || 'Unknown title'}</span>
                            {showSource && song.source === 'community' && <CommunityBadge />}
                            {isEligible && <span className="w-1.5 h-1.5 rounded-full bg-emerald-400 shrink-0" title="publish eligible" />}
                        </span>
                        {queueStyle
                            ? <span className="text-xs text-gray-400 truncate">{song.properties.artistName || 'Unknown artist'}</span>
                            : <span className="text-sm text-sky-500 truncate">{song.properties.artistName || 'Unknown artist'} · {song.properties.collectionName || 'Unknown album'}</span>}
                    </div>
                    {queueStyle && isCurrentSong && !selectMode && (
                        <span data-testid="row-playing" data-playing={showPause} className="shrink-0 text-sky-500">
                            {showPause ? <FaPause size={9} /> : <FaPlay size={9} />}
                        </span>
                    )}
                    {!selectMode ? (
                        <div className="shrink-0" onClick={e => e.stopPropagation()}>
                            {actions}
                        </div>
                    ) : (inLibrary || offlineCached) && (
                        <div className="flex items-center gap-1.5 shrink-0">
                            {inLibrary && <FaBookmark size={10} className="text-sky-500" />}
                            {offlineCached && <FaCloudDownloadAlt size={10} className="text-sky-400" />}
                        </div>
                    )}
                </div>
            </>
        )
    }

    return (
        <>
            <div
                data-testid="song-card"
                data-song-id={song.songId}
                data-unsaved={unsavedOffline ? 'true' : undefined}
                onClick={e => handleCardClick(e)}
                onContextMenu={handleContextMenu}
                role="button"
                tabIndex={0}
                onKeyDown={e => (e.key === 'Enter' || e.key === ' ') && handleCardClick()}
                onTouchStart={handleTouchStart}
                onTouchEnd={cancelLongPress}
                onTouchMove={cancelLongPress}
                className={`${unsavedOffline ? 'opacity-50 ' : ''}relative dark:hover:bg-gray-900 hover:bg-gray-200 rounded-md p-2 w-full cursor-pointer touch-manipulation select-none ${isSelected ? 'bg-sky-50 dark:bg-sky-950/30' : selected ? 'bg-gray-300 dark:bg-gray-800' : ''}`}
            >
                {checkboxOverlay}
                <div className="flex flex-row justify-between">
                    <div className={`flex flex-row rounded-lg min-w-0 transition-all ${selectMode ? 'ml-8' : ''}`}>
                        <div className="shrink-0">
                            {artSrc(400) ? (
                                <Image className="rounded-md object-contain w-16 h-16 md:w-24 md:h-24" alt="" src={artSrc(200)!} width={96} height={96} unoptimized={song.artworkCached && !artworkFailed} onError={onArtError} />
                            ) : (
                                <div className="rounded-md w-16 h-16 md:w-24 md:h-24 bg-gray-100 dark:bg-gray-800 flex items-center justify-center text-2xl">🎵</div>
                            )}
                        </div>
                        <div className="flex flex-col px-3 min-w-0">
                            <span data-testid="song-track-name" className="text-lg md:text-2xl font-medium text-left truncate flex items-center gap-1.5">
                                {isPrivate && <FaLock size={12} className="text-gray-400 shrink-0" />}
                                <span className="truncate min-w-0">{song.properties.trackName || 'Unknown title'}</span>
                                {showSource && song.source === 'community' && <CommunityBadge />}
                                {isEligible && <span className="w-2 h-2 rounded-full bg-emerald-400 shrink-0" title="publish eligible" />}
                            </span>
                            <span className="font-medium text-sky-500 text-left truncate">{`${song.properties.artistName || 'Unknown artist'} · ${song.properties.collectionName || 'Unknown album'}`}</span>
                            <span className="flex gap-2 font-medium text-gray-500">
                                <span>{song.properties.trackNumber && song.properties.trackCount ? `${song.properties.trackNumber} of ${song.properties.trackCount}` : '—'}</span>
                                <span>·</span>
                                <span>{song.properties.releaseDate || '—'}</span>
                            </span>
                        </div>
                    </div>
                    {!selectMode ? (
                        <div className="flex flex-col items-center justify-start shrink-0 ml-2" onClick={e => e.stopPropagation()}>
                            {actions}
                        </div>
                    ) : (inLibrary || offlineCached) && (
                        <div className="flex flex-col items-center justify-center gap-1.5 shrink-0 ml-2">
                            {inLibrary && <FaBookmark size={12} className="text-sky-500" />}
                            {offlineCached && <FaCloudDownloadAlt size={12} className="text-sky-400" />}
                        </div>
                    )}
                </div>
            </div>
        </>
    )
}

const Song = memo(SongInner, (prev, next) => (
    prev.song.songId === next.song.songId &&
    prev.song.properties === next.song.properties &&
    prev.song.artworkCached === next.song.artworkCached &&
    prev.song.artworkUpdatedAt === next.song.artworkUpdatedAt &&
    prev.song.parentSongId === next.song.parentSongId &&
    prev.song.rootSongId === next.song.rootSongId &&
    prev.selected === next.selected &&
    prev.inLibrary === next.inLibrary &&
    prev.cachedOffline === next.cachedOffline &&
    prev.compact === next.compact &&
    prev.queueStyle === next.queueStyle &&
    prev.rank === next.rank &&
    prev.isPrivate === next.isPrivate &&
    prev.selectMode === next.selectMode &&
    prev.isSelected === next.isSelected &&
    prev.showSource === next.showSource &&
    prev.hasDraft === next.hasDraft &&
    prev.isEligible === next.isEligible &&
    prev.unsavedOffline === next.unsavedOffline &&
    prev.playlists === next.playlists
))

export default Song
