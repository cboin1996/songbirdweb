'use client'
import { Fragment, useEffect, useMemo, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import Image from 'next/image'
import { FaTimes, FaCheck, FaBars, FaMusic } from 'react-icons/fa'
import { Properties, artworkUrl, songArtworkUrl } from '../lib/data'
import { ArtImage } from './art-image'
import { useMultiSelect } from '../lib/use-multi-select'
import { useVirtualList } from '../lib/use-virtual-list'

export interface PickerSong {
    uuid: string
    properties: Properties | null
    artwork_cached?: boolean
    artwork_updated_at?: number | null
}

interface SongPickerModalProps {
    open: boolean
    onClose(): void
    title: string
    titleActions?: React.ReactNode
    // A row of buttons under the header, for those that would crowd the title.
    toolbar?: React.ReactNode
    songs: PickerSong[]
    // select
    selectable?: boolean
    initialSelected?: Set<string>
    actionLabel?: string
    actionLoading?: boolean
    onConfirm?(selectedIds: string[]): void
    // reorder
    reorderable?: boolean
    onReorder?(songs: PickerSong[]): void
    emptyState?: string
    // ineligible rows (uuid → list of missing field labels)
    disabledItems?: Record<string, string[]>
    showTrackNumber?: boolean
    // The album beside the artist, where the choice depends on it (publishing).
    showAlbum?: boolean
    testId?: string
    // Draws a row's song in place of the plain artwork and title (the
    // album and playlist pop-ups use the library's playable row).
    renderSong?(song: PickerSong): React.ReactNode
    rowHeight?: number
    // A line above some rows (an album's disc headings), by song uuid, all of one height.
    headings?: { height: number; byId: Map<string, React.ReactNode> }
}

const ROW_H = 52

export default function SongPickerModal({
    open, onClose, title, titleActions, toolbar, songs,
    selectable = false, initialSelected, actionLabel, actionLoading, onConfirm,
    reorderable = false, onReorder,
    emptyState = 'no songs',
    disabledItems,
    showTrackNumber = false,
    showAlbum = false,
    testId,
    renderSong,
    rowHeight = ROW_H,
    headings,
}: SongPickerModalProps) {
    const allIds = useMemo(() => songs.map(s => s.uuid), [songs])
    const { selected, toggle, selectAll, clearAll, setAll, startDrag, continueDrag, endDrag } = useMultiSelect(allIds)
    const containerRef = useRef<HTMLDivElement>(null)
    const dragReorderRef = useRef<number | null>(null)
    const [dropTarget, setDropTarget] = useState<number | null>(null)
    const [draggedIdx, setDraggedIdx] = useState<number | null>(null)

    const hasDisabled = !!disabledItems && Object.keys(disabledItems).length > 0

    // Eligible UUIDs = those NOT in disabledItems. Used to scope "select all"
    // to selectable rows only.
    const eligibleIds = useMemo(() => {
        if (!hasDisabled) return allIds
        return allIds.filter(id => !disabledItems![id])
    }, [allIds, disabledItems, hasDisabled])

    // Sorted-eligible-first when not reorderable. Memoized so re-renders with stable
    // songs/disabledItems don't re-run the sort or trigger setOrder thrashing.
    const sortedSongs = useMemo(() => {
        if (!hasDisabled || reorderable) return songs
        return [...songs].sort((a, b) => {
            const aDis = disabledItems![a.uuid] ? 1 : 0
            const bDis = disabledItems![b.uuid] ? 1 : 0
            return aDis - bDis
        })
    }, [songs, disabledItems, hasDisabled, reorderable])

    // Order is state only when reorderable (drag mutates it); otherwise it's derived.
    const [reorderState, setReorderState] = useState<PickerSong[]>(songs)
    useEffect(() => { if (reorderable) setReorderState(songs) }, [songs, reorderable])
    const order = reorderable ? reorderState : sortedSongs
    const setOrder = reorderable ? setReorderState : (() => {}) // no-op for non-reorderable

    // The list is measured in rows; headings are few, so extra overscan covers the drift they cause.
    const headingIdx = order.flatMap((s, i) => headings?.byId.has(s.uuid) ? [i] : [])
    const headingH = headings?.height ?? 0
    const { start, end, totalHeight, offsetTop } = useVirtualList(containerRef, order.length, rowHeight, 3 + headingIdx.length, open)

    // apply initialSelected when modal opens
    useEffect(() => {
        if (open && initialSelected) setAll([...initialSelected])
        if (!open) clearAll()
    // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [open])

    // ctrl+A
    useEffect(() => {
        if (!open || !selectable) return
        const handler = (e: KeyboardEvent) => {
            if ((e.ctrlKey || e.metaKey) && e.key === 'a') { e.preventDefault(); setAll(eligibleIds) }
            if (e.key === 'Escape') onClose()
        }
        window.addEventListener('keydown', handler)
        return () => window.removeEventListener('keydown', handler)
    // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [open, selectable])

    function handleConfirm() {
        onConfirm?.([...selected])
    }

    function onContainerPointerMove(e: React.PointerEvent) {
        const el = document.elementFromPoint(e.clientX, e.clientY)
        if (selectable) {
            const id = (el?.closest('[data-picker-id]') as HTMLElement | null)?.dataset.pickerId
            if (id) continueDrag(id)
        }
        if (reorderable && dragReorderRef.current !== null) {
            const idxStr = (el?.closest('[data-reorder-idx]') as HTMLElement | null)?.dataset.reorderIdx
            if (idxStr !== undefined) {
                const idx = parseInt(idxStr)
                const from = dragReorderRef.current
                if (idx === from) { setDropTarget(null); return }
                setDropTarget(idx > from ? idx + 1 : idx)
            }
        }
    }

    function onContainerPointerUp() {
        endDrag()
        if (dragReorderRef.current !== null && dropTarget !== null && dragReorderRef.current !== dropTarget && dragReorderRef.current !== dropTarget - 1) {
            const next = [...order]
            const from = dragReorderRef.current
            const [moved] = next.splice(from, 1)
            const insertAt = dropTarget > from ? dropTarget - 1 : dropTarget
            next.splice(insertAt, 0, moved)
            setOrder(next)
            onReorder?.(next)
        }
        dragReorderRef.current = null
        setDraggedIdx(null)
        setDropTarget(null)
    }

    if (!open) return null

    const body = (
        <div data-testid={testId} className="fixed inset-x-0 top-[var(--offline-banner-h,0px)] bottom-[var(--player-bar-h,88px)] sm:inset-x-0 sm:bottom-0 z-[80] flex items-end sm:items-center justify-center">
            {/* backdrop */}
            <div className="absolute inset-0 bg-black/40 backdrop-blur-sm" onClick={onClose} />
            <div className="relative z-10 w-full sm:w-[480px] max-h-[min(85svh,calc(100%-0.5rem))] sm:max-h-[min(85vh,calc(100%-2rem))] flex flex-col bg-surface border border-gray-200 dark:border-gray-700 rounded-t-2xl sm:rounded-lg shadow-lg overflow-hidden">
                {/* header */}
                <div className="flex items-center justify-between px-4 py-3 border-b border-gray-100 dark:border-gray-800 shrink-0">
                    <span className="font-semibold text-sm flex-1 min-w-0 truncate">{title}</span>
                    <div className="flex items-center gap-3 shrink-0">
                        {titleActions}
                        <button onClick={onClose} aria-label="Close" className="text-gray-400 hover:text-gray-600 dark:hover:text-gray-300 p-2 -m-1 touch-manipulation">
                            <FaTimes size={14} />
                        </button>
                    </div>
                </div>

                {toolbar && (
                    <div className="flex flex-wrap items-center gap-2 px-4 py-2 border-b border-gray-100 dark:border-gray-800 shrink-0">{toolbar}</div>
                )}

                {/* song count + selected count */}
                {selectable && (
                    <div className="flex items-center justify-between gap-3 px-4 py-1.5 border-b border-gray-100 dark:border-gray-800 shrink-0">
                        <span className="text-xs text-gray-400">
                            {selected.size > 0 ? `${selected.size} of ${songs.length} selected` : `${songs.length} song${songs.length !== 1 ? 's' : ''}`}
                        </span>
                        <button
                            onClick={selected.size === eligibleIds.length ? clearAll : () => setAll(eligibleIds)}
                            className="text-xs text-sky-500 hover:text-sky-400 font-medium"
                        >
                            {selected.size === eligibleIds.length
                                ? 'deselect all'
                                : hasDisabled ? 'select eligible' : 'select all'}
                        </button>
                    </div>
                )}

                {/* virtual list */}
                <div
                    ref={containerRef}
                    className="overflow-y-auto flex-1"
                    onPointerMove={onContainerPointerMove}
                    onPointerUp={onContainerPointerUp}
                    onPointerLeave={onContainerPointerUp}
                >
                    {order.length === 0
                        ? <p className="text-sm text-gray-400 text-center py-10">{emptyState}</p>
                        : (
                            <div style={{ height: totalHeight + headingIdx.length * headingH }}>
                                <div style={{ paddingTop: offsetTop + headingIdx.filter(i => i < start).length * headingH }}>
                                    {order.slice(start, end).map((song, relIdx) => {
                                        const absIdx = start + relIdx
                                        const sp = song.properties
                                        const art = sp?.artworkUrl100
                                            ? artworkUrl(sp.artworkUrl100, 200)
                                            : song.artwork_cached
                                                ? songArtworkUrl(song.uuid, true, undefined, 200, song.artwork_updated_at)
                                                : null
                                        const isSelected = selected.has(song.uuid)
                                        const isDropTarget = dropTarget === absIdx
                                        const isBeingDragged = draggedIdx === absIdx
                                        const isDropAfter = dropTarget === absIdx + 1 && absIdx === order.length - 1 && !isBeingDragged
                                        const missingFields = disabledItems?.[song.uuid]
                                        const isDisabled = missingFields !== undefined

                                        return (
                                            <Fragment key={song.uuid}>
                                            {headings?.byId.get(song.uuid)}
                                            <div
                                                data-picker-id={isDisabled ? undefined : song.uuid}
                                                data-reorder-idx={absIdx}
                                                style={{ height: rowHeight }}
                                                className={`flex items-center gap-3 ${renderSong ? 'px-1' : 'px-4'} border-t-2 border-b-2 transition-colors select-none ${
                                                    isDropTarget ? 'border-t-sky-500' : 'border-t-transparent'
                                                } ${isDropAfter ? 'border-b-sky-500' : 'border-b-transparent'} ${isBeingDragged ? 'opacity-40' : ''} ${isDisabled ? 'opacity-40' : isSelected ? 'bg-sky-50 dark:bg-sky-950/30' : 'hover:bg-gray-50 dark:hover:bg-gray-800/50'}`}
                                            >
                                                {/* reorder handle */}
                                                {reorderable && (
                                                    <span
                                                        className="text-gray-300 dark:text-gray-600 cursor-grab active:cursor-grabbing shrink-0 touch-none select-none p-3 -m-3"
                                                        onPointerDown={(e) => { e.preventDefault(); dragReorderRef.current = absIdx; setDraggedIdx(absIdx) }}
                                                    >
                                                        <FaBars size={14} />
                                                    </span>
                                                )}

                                                {/* checkbox */}
                                                {selectable && (
                                                    <div
                                                        className={`shrink-0 w-5 h-5 rounded border-2 flex items-center justify-center ${
                                                            isDisabled
                                                                ? 'border-gray-200 dark:border-gray-700 cursor-not-allowed'
                                                                : isSelected
                                                                    ? 'bg-sky-500 border-sky-500 cursor-pointer'
                                                                    : 'border-gray-300 dark:border-gray-600 hover:border-sky-400 cursor-pointer'
                                                        }`}
                                                        onPointerDown={isDisabled ? undefined : (e) => { e.preventDefault(); startDrag(song.uuid) }}
                                                        onClick={isDisabled ? undefined : (e) => toggle(song.uuid, e.shiftKey)}
                                                    >
                                                        {isSelected && !isDisabled && <FaCheck size={9} className="text-white" />}
                                                    </div>
                                                )}

                                                {renderSong && !isDisabled ? (
                                                    <div className="flex-1 min-w-0">{renderSong(song)}</div>
                                                ) : (<>
                                                {showTrackNumber && (
                                                    <span className="text-xs text-gray-400 w-5 text-right shrink-0">{sp?.trackNumber ?? ''}</span>
                                                )}

                                                {/* artwork */}
                                                {(() => {
                                                    const stand = <div className="w-9 h-9 rounded shrink-0 bg-gray-100 dark:bg-gray-800 flex items-center justify-center"><FaMusic size={11} className="text-gray-400" /></div>
                                                    return art
                                                        ? <ArtImage src={art} alt="" width={36} height={36} className="rounded shrink-0 object-cover" unoptimized={song.artwork_cached} fallback={stand} />
                                                        : stand
                                                })()}

                                                {/* text */}
                                                <div className="flex-1 min-w-0">
                                                    <p className="text-sm font-medium truncate">{sp?.trackName ?? '—'}</p>
                                                    {isDisabled
                                                        ? <p className="text-xs text-amber-500 truncate">missing: {missingFields.join(', ')}</p>
                                                        : <p className="text-xs text-gray-400 truncate">{sp?.artistName ?? '—'}{showAlbum && ` · ${sp?.collectionName || 'no album'}`}</p>
                                                    }
                                                </div>
                                                </>)}
                                            </div>
                                            </Fragment>
                                        )
                                    })}
                                </div>
                            </div>
                        )
                    }
                </div>

                {/* footer action */}
                {selectable && actionLabel && onConfirm && (
                    <div className="px-4 py-3 border-t border-gray-100 dark:border-gray-800 shrink-0 flex justify-end gap-2">
                        <button onClick={onClose} className="px-4 py-2 text-sm text-gray-500 hover:text-gray-700 dark:hover:text-gray-300">
                            Cancel
                        </button>
                        <button
                            onClick={handleConfirm}
                            disabled={selected.size === 0 || actionLoading}
                            className="px-4 py-2 text-sm font-medium bg-sky-500 hover:bg-sky-400 disabled:opacity-40 disabled:cursor-not-allowed text-white rounded-lg transition-colors"
                        >
                            {actionLoading ? 'working…' : `${actionLabel} (${selected.size})`}
                        </button>
                    </div>
                )}
            </div>
        </div>
    )

    return createPortal(body, document.body)
}
