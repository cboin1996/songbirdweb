'use client'
import { LONG_PRESS_MS } from '../lib/long-press'
import { useEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import type { PlayableSong } from '../lib/data'
import { FetchError, createCollectionShareToken, removeServerOfflineSong, type ShareCollectionKind } from '../lib/data'
import { copyText, shareUrl } from '../lib/clipboard'
import { uncacheSong } from '../lib/offline'
import { useOfflineSave } from '../lib/offline-save-context'
import { useOnline } from '../lib/use-online'
import { usePlayerActions } from './player'
import { useToast } from './toast'
import type { CollectionSong, CollectionSource } from './collection-song-row'
import { FaEllipsisV, FaPlay } from 'react-icons/fa'

export interface MenuItem {
    label: string
    onSelect?: () => void
    /** A sub-list shown under the item when it is picked (Add to playlist). */
    children?: MenuItem[]
    hint?: string
    danger?: boolean
    disabled?: boolean
}

export type MenuPos = { x: number; y: number }

const MENU_W = 200
const itemClass = 'whitespace-nowrap block w-full text-left px-3 py-2 text-sm hover:bg-gray-100 dark:hover:bg-gray-700 active:bg-gray-100 dark:active:bg-gray-700 disabled:opacity-40 disabled:cursor-not-allowed touch-manipulation'

/**
 * The album / playlist actions menu, for a pop-up header's ⋮ and a card's
 * right-click or long-press. `songs` is null while a playlist's songs load.
 * Above the pop-ups (z-80), like the song menu.
 */
export default function CollectionMenu({ pos, onClose, songs, source, share, before = [], after = [] }: {
    pos: MenuPos
    onClose: () => void
    songs: CollectionSong[] | null
    source: CollectionSource
    /** What "Copy share link" shares; left out, the item is too (an unknown album). */
    share?: { kind: ShareCollectionKind; id: string }
    before?: MenuItem[]
    after?: MenuItem[]
}) {
    const items = [...before, ...useCollectionItems(songs, source, share), ...after]
    const [openChild, setOpenChild] = useState<string | null>(null)
    const ref = useRef<HTMLDivElement>(null)
    const [place, setPlace] = useState({ top: pos.y + 4, left: Math.max(4, Math.min(pos.x, window.innerWidth - MENU_W - 4)) })

    // Keep the menu on screen: flip it above the point when it would run off the bottom.
    useEffect(() => {
        const h = ref.current?.offsetHeight ?? 0
        if (pos.y + 4 + h > window.innerHeight - 4) setPlace(p => ({ ...p, top: Math.max(4, pos.y - h - 4) }))
    }, [pos.y, songs])

    useEffect(() => {
        const close = (e: KeyboardEvent) => { if (e.key === 'Escape') onClose() }
        window.addEventListener('keydown', close)
        return () => window.removeEventListener('keydown', close)
    }, [onClose])

    // Placed from where it was opened; scrolling the page or a list moves that away. Its own
    // scroll doesn't. Only the user's scroll counts (wheel, swipe): a list that settles or
    // restores its position just after the menu opens must not close it.
    useEffect(() => {
        const close = (e: Event) => { if (!ref.current?.contains(e.target as Node)) onClose() }
        const opts = { capture: true, passive: true }
        document.addEventListener('wheel', close, opts)
        document.addEventListener('touchmove', close, opts)
        return () => {
            document.removeEventListener('wheel', close, opts)
            document.removeEventListener('touchmove', close, opts)
        }
    }, [onClose])

    return createPortal(
        <>
            <div className="fixed inset-0 z-[85]" onClick={onClose} onContextMenu={e => { e.preventDefault(); onClose() }} />
            <div
                ref={ref}
                role="menu"
                data-testid="collection-menu"
                className="fixed z-[90] bg-surface border border-gray-200 dark:border-gray-700 rounded-xl shadow-xl py-1 max-h-[70vh] overflow-y-auto"
                style={{ top: place.top, left: place.left, minWidth: 160, maxWidth: MENU_W + 40 }}
                onClick={e => e.stopPropagation()}
            >
                {songs === null && <p className="px-3 py-2 text-sm text-gray-400">loading…</p>}
                {items.map(item => (
                    <div key={item.label}>
                        <button
                            disabled={item.disabled}
                            onClick={() => {
                                if (item.children) { setOpenChild(c => (c === item.label ? null : item.label)); return }
                                onClose()
                                item.onSelect?.()
                            }}
                            className={`${itemClass} ${item.danger ? 'text-red-500' : ''}`}
                        >
                            {item.label}
                            {item.hint && <span className="block text-xs text-gray-400 whitespace-normal">{item.hint}</span>}
                        </button>
                        {item.children && openChild === item.label && (
                            <div className="border-t border-gray-100 dark:border-gray-700">
                                {item.children.map(child => (
                                    <button key={child.label} disabled={child.disabled}
                                        onClick={() => { onClose(); child.onSelect?.() }}
                                        className={`${itemClass} pl-5 overflow-hidden text-ellipsis text-gray-500 dark:text-gray-400`}>
                                        {child.label}
                                    </button>
                                ))}
                            </div>
                        )}
                    </div>
                ))}
            </div>
        </>,
        document.body,
    )
}

/** Play next, Play last and Save / Remove offline for a whole collection. */
function useCollectionItems(
    songs: CollectionSong[] | null,
    source: CollectionSource,
    share?: { kind: ShareCollectionKind; id: string },
): MenuItem[] {
    const { queueSongs } = usePlayerActions()
    const { cachedIds, setCachedIds, cacheSongsById, savingAll } = useOfflineSave()
    const online = useOnline()
    const { showToast } = useToast()
    if (songs === null) return []

    const playable: PlayableSong[] = songs.filter(s => s.properties).map(s => ({
        uuid: s.uuid, properties: s.properties!, artwork_cached: s.artwork_cached, artwork_updated_at: s.artwork_updated_at, source,
    }))
    const allSaved = songs.length > 0 && songs.every(s => cachedIds.has(s.uuid))

    async function removeOffline() {
        let failed = 0
        for (const song of songs!) {
            try {
                await removeServerOfflineSong(song.uuid)
                await uncacheSong(song.uuid)
                setCachedIds(prev => { const next = new Set(prev); next.delete(song.uuid); return next })
            } catch { failed++ }
        }
        if (failed) showToast(`${failed} song${failed > 1 ? 's' : ''} failed to remove offline`, true)
        else showToast(`removed ${songs!.length} song${songs!.length > 1 ? 's' : ''} from offline`)
    }

    return [
        { label: 'Play next', disabled: playable.length === 0, onSelect: () => queueSongs(playable, 'next') },
        { label: 'Play last', disabled: playable.length === 0, onSelect: () => queueSongs(playable, 'last') },
        allSaved
            ? { label: 'Remove offline', hint: 'un-saves these songs everywhere', onSelect: () => { void removeOffline() } }
            : {
                label: 'Save offline',
                disabled: !online || savingAll || songs.length === 0,
                onSelect: () => { void cacheSongsById(songs.filter(s => !cachedIds.has(s.uuid))) },
            },
        ...(share ? [{
            label: 'Copy share link',
            hint: 'public songs only · expires in a day',
            disabled: !online,
            onSelect: () => { void copyShareLink(share) },
        }] : []),
    ]

    async function copyShareLink(target: { kind: ShareCollectionKind; id: string }) {
        try {
            const { token } = await createCollectionShareToken(target.kind, target.id)
            await copyText(shareUrl(token))
            showToast('share link copied')
        } catch (e) {
            showToast(e instanceof FetchError && e.status === 409 ? 'no public songs to share' : 'could not create a share link', true)
        }
    }
}

/**
 * Right-click and long-press on a card open its menu at the pointer; the tap
 * that ends a long press doesn't also open the card.
 */
export function useCardMenu(open: (pos: MenuPos) => void) {
    const timer = useRef<ReturnType<typeof setTimeout> | null>(null)
    const fired = useRef(false)
    const cancel = () => { if (timer.current) { clearTimeout(timer.current); timer.current = null } }
    return {
        onContextMenu: (e: React.MouseEvent) => {
            e.preventDefault()
            e.stopPropagation()
            cancel()
            open({ x: e.clientX, y: e.clientY })
        },
        onTouchStart: (e: React.TouchEvent) => {
            fired.current = false
            const t = e.touches[0]
            const at = { x: t?.clientX ?? 0, y: t?.clientY ?? 0 }
            cancel()
            timer.current = setTimeout(() => { timer.current = null; fired.current = true; open(at) }, LONG_PRESS_MS)
        },
        onTouchEnd: cancel,
        onTouchMove: cancel,
        /** True once, for the click that ends a long press. */
        consumeClick: () => { const f = fired.current; fired.current = false; return f },
    }
}

/** A card's visible ⋮, since a touch screen shows no sign of the long press. A span: cards are buttons. */
export function CardMenuButton({ onMenu }: { onMenu: (pos: MenuPos) => void }) {
    return (
        <span
            role="button"
            data-testid="card-menu-button"
            aria-label="More options"
            onClick={e => {
                e.stopPropagation()
                const r = e.currentTarget.getBoundingClientRect()
                onMenu({ x: r.right - MENU_W, y: r.bottom })
            }}
            onTouchStart={e => e.stopPropagation()}
            className="shrink-0 p-2 -m-1 text-gray-400 hover:text-sky-500 active:text-sky-500 cursor-pointer touch-manipulation"
        >
            <FaEllipsisV size={12} />
        </span>
    )
}

/** A pop-up header's "play all" button, which always starts the collection afresh, and ⋮ menu button. */
export function CollectionHeaderActions({ label = 'play all', onPlay, onMenu }: {
    label?: string
    onPlay: () => void
    onMenu: (pos: MenuPos) => void
}) {
    return (
        <>
            <button
                data-testid="collection-play"
                onClick={onPlay}
                className="flex items-center gap-1.5 px-3 py-1 bg-sky-500 hover:bg-sky-400 text-white rounded-full text-sm font-medium transition-colors touch-manipulation"
            >
                <FaPlay size={9} />
                {label}
            </button>
            <button
                data-testid="collection-menu-button"
                aria-label="More options"
                onClick={e => {
                    const r = e.currentTarget.getBoundingClientRect()
                    onMenu({ x: r.right - MENU_W, y: r.bottom })
                }}
                className="text-gray-400 hover:text-sky-500 p-2 -m-1 touch-manipulation"
            >
                <FaEllipsisV size={13} />
            </button>
        </>
    )
}
