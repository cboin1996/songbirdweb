'use client'
import { useMemo, useState } from 'react'
import {
    Playlist, PlaylistSong,
    createPlaylist, renamePlaylist, deletePlaylist,
    fetchPlaylistSongs, bulkRemoveSongsFromPlaylist, reorderPlaylistSongs,
} from '../../lib/data'
import { usePlayer } from '../../components/player'
import { useStartSong } from '../../components/use-start-song'
import {
    FaPlay, FaPause, FaPlus, FaTimes, FaMusic,
    FaHeadphones, FaHeart, FaStar, FaList, FaFire, FaBolt, FaGlobe, FaDrum, FaGuitar,
} from 'react-icons/fa'
import { routes } from '../../lib/routes'
import SongPickerModal, { PickerSong } from '../../components/song-picker-modal'
import CollectionSongRow, { COLLECTION_ROW_H } from '../../components/collection-song-row'
import CollectionMenu, { CollectionHeaderActions, CardMenuButton, useCardMenu, type MenuPos } from '../../components/collection-menu'

const PLAYLIST_ICONS: Record<string, React.ComponentType<{ size?: number; className?: string }>> = {
    music: FaMusic,
    headphones: FaHeadphones,
    heart: FaHeart,
    star: FaStar,
    list: FaList,
    fire: FaFire,
    bolt: FaBolt,
    globe: FaGlobe,
    drum: FaDrum,
    guitar: FaGuitar,
}
const ICON_KEYS = Object.keys(PLAYLIST_ICONS)

const BG_COLORS = [
    'bg-sky-500', 'bg-violet-500', 'bg-rose-500', 'bg-amber-500',
    'bg-emerald-500', 'bg-pink-500', 'bg-indigo-500', 'bg-teal-500',
]
function plBg(id: string) { return BG_COLORS[id.charCodeAt(0) % BG_COLORS.length] }

function PlaylistIcon({ pl, size = 22 }: { pl: Playlist; size?: number }) {
    const Icon = PLAYLIST_ICONS[pl.icon ?? 'music'] ?? FaMusic
    return <Icon size={size} className="text-white" />
}

function IconPicker({ value, onChange }: { value: string; onChange: (k: string) => void }) {
    return (
        <div data-testid="icon-picker" className="flex flex-wrap gap-1">
            {ICON_KEYS.map(k => {
                const Icon = PLAYLIST_ICONS[k]
                return (
                    <button
                        key={k}
                        type="button"
                        onClick={() => onChange(k)}
                        className={`p-1.5 rounded-lg transition-colors ${value === k ? 'bg-sky-500 text-white' : 'text-gray-400 hover:text-sky-500 hover:bg-gray-100 dark:hover:bg-gray-800'}`}
                    >
                        <Icon size={14} />
                    </button>
                )
            })}
        </div>
    )
}

// A card that opens on a tap and shows its menu on right-click or long-press.
function CardButton({ onOpen, onMenu, className, children }: { onOpen: () => void; onMenu: (pos: MenuPos) => void; className: string; children: React.ReactNode }) {
    const { consumeClick, ...menuHandlers } = useCardMenu(onMenu)
    return (
        <button onClick={() => { if (!consumeClick()) onOpen() }} {...menuHandlers} className={className}>
            {children}
        </button>
    )
}

export default function PlaylistsView({
    playlists,
    onRefresh,
    libraryIds,
    cachedIds,
    online,
    onCacheChange,
    onRowRemoved,
}: {
    playlists: Playlist[]
    onRefresh: () => void
    libraryIds: Set<string>
    cachedIds: Set<string>
    online: boolean
    onCacheChange: (songId: string, cached: boolean) => void
    onRowRemoved: (songId: string) => void
}) {
    const { play, pause, resume, isPlaying, playContext } = usePlayer()
    const startSong = useStartSong()
    const [newName, setNewName] = useState('')
    const [newIcon, setNewIcon] = useState('music')
    const [creating, setCreating] = useState(false)
    const [loadingId, setLoadingId] = useState<string | null>(null)

    // modal
    const [modalSongs, setModalSongs] = useState<PickerSong[]>([])
    const [modalFull, setModalFull] = useState<Map<string, PlaylistSong>>(new Map())
    const playlistStubs = useMemo(() => playlists.map(p => ({ id: p.id, name: p.name })), [playlists])
    const [modalPlaylist, setModalPlaylist] = useState<Playlist | null>(null)
    const [modalLoading, setModalLoading] = useState(false)

    // rename (inline in modal header)
    const [renaming, setRenaming] = useState(false)
    const [renameValue, setRenameValue] = useState('')
    const [renameIcon, setRenameIcon] = useState('music')

    // card / header menu; songs is null while they load
    const [menu, setMenu] = useState<{ pl: Playlist; pos: MenuPos; songs: PlaylistSong[] | null; header: boolean } | null>(null)

    async function openModal(pl: Playlist) {
        setLoadingId(pl.id)
        const songs = await fetchPlaylistSongs(pl.id)
        setModalPlaylist(pl)
        setModalSongs(songs.map(s => ({ uuid: s.uuid, properties: s.properties, artwork_cached: s.artwork_cached, artwork_updated_at: s.artwork_updated_at })))
        setModalFull(new Map(songs.map(s => [s.uuid, s])))
        setLoadingId(null)
    }

    function closeModal() {
        setModalPlaylist(null)
        setModalSongs([])
        setRenaming(false)
    }

    async function handleCreate(e: React.FormEvent) {
        e.preventDefault()
        const name = newName.trim()
        if (!name) return
        try {
            await createPlaylist(name, newIcon)
            setNewName('')
            setNewIcon('music')
            setCreating(false)
            onRefresh()
        } catch {}
    }

    async function handleRename(e: React.FormEvent) {
        e.preventDefault()
        if (!modalPlaylist) return
        const name = renameValue.trim()
        if (!name) return
        try {
            const updated = await renamePlaylist(modalPlaylist.id, name, renameIcon)
            setModalPlaylist(updated)
            setRenaming(false)
            onRefresh()
        } catch {}
    }

    function openRename() {
        if (!modalPlaylist) return
        setRenameValue(modalPlaylist.name)
        setRenameIcon(modalPlaylist.icon ?? 'music')
        setRenaming(true)
    }

    async function handleDelete() {
        if (!modalPlaylist) return
        if (!confirm(`Delete "${modalPlaylist.name}"?`)) return
        try {
            await deletePlaylist(modalPlaylist.id)
            closeModal()
            onRefresh()
        } catch {}
    }

    async function openMenu(pl: Playlist, pos: MenuPos) {
        setMenu({ pl, pos, songs: null, header: false })
        try {
            const songs = await fetchPlaylistSongs(pl.id)
            setMenu(m => (m && m.pl.id === pl.id && !m.header ? { ...m, songs } : m))
        } catch {
            setMenu(m => (m && m.pl.id === pl.id && !m.header ? { ...m, songs: [] } : m))
        }
    }

    function source(pl: Playlist) {
        return { label: `Playlist · ${pl.name}`, href: `${routes.library}?view=playlists`, id: pl.id }
    }

    async function startRename(pl: Playlist) {
        await openModal(pl)
        setRenameValue(pl.name)
        setRenameIcon(pl.icon ?? 'music')
        setRenaming(true)
    }

    async function deleteFromMenu(pl: Playlist) {
        if (!confirm(`Delete "${pl.name}"?`)) return
        try { await deletePlaylist(pl.id); onRefresh() } catch {}
    }

    async function handleRemove(idsToRemove: string[]) {
        if (!modalPlaylist || !idsToRemove.length) return
        setModalLoading(true)
        try {
            await bulkRemoveSongsFromPlaylist(modalPlaylist.id, idsToRemove)
            setModalSongs(prev => prev.filter(s => !idsToRemove.includes(s.uuid)))
            onRefresh()
        } catch {}
        setModalLoading(false)
    }

    async function handleReorder(reordered: PickerSong[]) {
        if (!modalPlaylist) return
        setModalSongs(reordered)
        try { await reorderPlaylistSongs(modalPlaylist.id, reordered.map(s => s.uuid)) } catch {}
    }

    // The card's play button: pauses or resumes the playlist it is already on.
    function toggleOrPlay(songs: PlaylistSong[], pl: Playlist) {
        if (playContext?.id === pl.id) { if (isPlaying) pause(); else resume(); return }
        playAll(songs, pl)
    }

    function playAll(songs: PlaylistSong[], pl: Playlist) {
        const playable = songs.filter(s => s.properties)
        if (!playable.length) return
        const first = startSong(playable)
        if (!first) return
        const ctx = source(pl)
        play(
            { uuid: first.uuid, properties: first.properties!, artwork_cached: first.artwork_cached, artwork_updated_at: first.artwork_updated_at, source: ctx },
            playable.map(s => ({ uuid: s.uuid, properties: s.properties!, artwork_cached: s.artwork_cached, artwork_updated_at: s.artwork_updated_at, source: ctx })),
            ctx
        )
    }

    // Rename sits in the row under the header, where its icons can wrap on a phone.
    const modalRename = modalPlaylist && renaming && (
        <form onSubmit={handleRename} data-testid="playlist-rename" className="flex flex-wrap items-center gap-1.5 w-full">
            <input
                autoFocus
                value={renameValue}
                onChange={e => setRenameValue(e.target.value)}
                className="flex-1 min-w-0 rounded bg-gray-100 dark:bg-gray-800 border border-gray-200 dark:border-gray-700 focus:border-sky-500 px-2 py-0.5 text-base md:text-xs outline-none"
            />
            <div className="order-last basis-full flex flex-wrap gap-0.5">
                {ICON_KEYS.map(k => {
                    const Icon = PLAYLIST_ICONS[k]
                    return (
                        <button key={k} type="button" onClick={() => setRenameIcon(k)}
                            className={`p-2 -m-0.5 rounded transition-colors touch-manipulation ${renameIcon === k ? 'bg-sky-500 text-white' : 'text-gray-400 hover:text-sky-500'}`}>
                            <Icon size={11} />
                        </button>
                    )
                })}
            </div>
            <button type="submit" className="text-xs px-2 py-0.5 bg-sky-500 text-white rounded shrink-0">save</button>
            <button type="button" onClick={() => setRenaming(false)} className="text-gray-400 hover:text-gray-600 p-2 -m-1 touch-manipulation">
                <FaTimes size={10} />
            </button>
        </form>
    )

    const modalTitleActions = modalPlaylist && (
        <>
            {!renaming && (
                <CollectionHeaderActions
                    onPlay={() => playAll(modalSongs.map(p => modalFull.get(p.uuid)).filter((x): x is PlaylistSong => !!x), modalPlaylist)}
                    onMenu={pos => setMenu({ pl: modalPlaylist, pos, songs: modalSongs.map(p => modalFull.get(p.uuid)).filter((x): x is PlaylistSong => !!x), header: true })}
                />
            )}
        </>
    )

    return (
        <div className="pb-8">
            {/* create form */}
            <div className="mb-4">
                {creating ? (
                    <form onSubmit={handleCreate} className="flex flex-col gap-2">
                        <div className="flex items-center gap-2">
                            <input
                                autoFocus
                                value={newName}
                                onChange={e => setNewName(e.target.value)}
                                placeholder="playlist name"
                                className="rounded-lg bg-gray-100 dark:bg-gray-900 border border-gray-200 dark:border-gray-700 focus:border-sky-500 px-3 py-1.5 text-base md:text-sm outline-none transition-colors"
                            />
                            <button type="submit" className="px-3 py-1.5 bg-sky-500 hover:bg-sky-400 text-white rounded-full text-sm">create</button>
                            <button type="button" onClick={() => { setCreating(false); setNewName(''); setNewIcon('music') }} className="text-gray-400 hover:text-gray-600 dark:hover:text-gray-300">
                                <FaTimes size={12} />
                            </button>
                        </div>
                        <IconPicker value={newIcon} onChange={setNewIcon} />
                    </form>
                ) : (
                    <button
                        onClick={() => setCreating(true)}
                        className="flex items-center gap-1.5 px-3 py-1 rounded-full text-sm font-medium text-gray-400 hover:text-sky-500 border border-gray-200 dark:border-gray-800 hover:border-sky-500 transition-colors"
                    >
                        <FaPlus size={10} />
                        new playlist
                    </button>
                )}
            </div>

            {playlists.length === 0 && (
                <p className="text-gray-400 text-sm py-4">no playlists yet</p>
            )}

            {/* grid */}
            <div className="grid grid-cols-3 sm:grid-cols-4 lg:grid-cols-5 xl:grid-cols-6 2xl:grid-cols-7 gap-1">
                {playlists.map(pl => {
                    const isActive = playContext?.id === pl.id
                    const isThisPlaying = isActive && isPlaying
                    return (
                        <CardButton
                            key={pl.id}
                            onOpen={() => openModal(pl)}
                            onMenu={pos => openMenu(pl, pos)}
                            className="group flex flex-col gap-2 rounded-lg p-2 text-left transition-colors hover:bg-gray-100 dark:hover:bg-gray-900 select-none"
                        >
                            <div className={`relative w-full aspect-square rounded-lg flex items-center justify-center ${plBg(pl.id)} ${loadingId === pl.id ? 'opacity-60' : ''}`}>
                                {loadingId === pl.id
                                    ? <div className="w-5 h-5 border-2 border-white border-t-transparent rounded-full animate-spin" />
                                    : <PlaylistIcon pl={pl} size={32} />
                                }
                                <div data-testid="playlist-card-play" className={`absolute inset-0 flex items-center justify-center transition-opacity rounded-lg ${isActive ? 'opacity-100' : 'opacity-0 group-hover:opacity-100'}`}>
                                    <div
                                        role="button"
                                        onClick={async e => {
                                            e.stopPropagation()
                                            const songs = await fetchPlaylistSongs(pl.id)
                                            toggleOrPlay(songs, pl)
                                        }}
                                        className="bg-black/40 rounded-full p-3 cursor-pointer"
                                    >
                                        {isThisPlaying ? <FaPause size={16} className="text-white" /> : <FaPlay size={16} className="text-white ml-0.5" />}
                                    </div>
                                </div>
                            </div>
                            <div className="flex items-start gap-1">
                                <div className="flex flex-col min-w-0 flex-1">
                                    <p className={`text-sm font-medium truncate${isActive ? ' text-sky-500' : ''}`}>{pl.name}</p>
                                    <p className="text-xs text-gray-400">{pl.song_count} songs</p>
                                </div>
                                <CardMenuButton onMenu={pos => openMenu(pl, pos)} />
                            </div>
                        </CardButton>
                    )
                })}
            </div>

            <SongPickerModal
                open={!!modalPlaylist}
                onClose={closeModal}
                title={modalPlaylist?.name ?? ''}
                titleActions={modalTitleActions}
                toolbar={modalRename || undefined}
                songs={modalSongs}
                selectable
                actionLabel="Remove"
                actionLoading={modalLoading}
                onConfirm={handleRemove}
                reorderable
                onReorder={handleReorder}
                emptyState="no songs — add via ⋮ on any song"
                rowHeight={COLLECTION_ROW_H}
                renderSong={picked => {
                    const song = modalFull.get(picked.uuid)
                    if (!song || !modalPlaylist) return null
                    return (
                        <CollectionSongRow
                            song={song}
                            source={{ label: `Playlist · ${modalPlaylist.name}`, href: `${routes.library}?view=playlists`, id: modalPlaylist.id }}
                            inLibrary={libraryIds.has(song.uuid)}
                            cached={cachedIds.has(song.uuid)}
                            online={online}
                            playlists={playlistStubs}
                            onPlaylistAdd={onRefresh}
                            onCacheChange={onCacheChange}
                            onRemove={() => onRowRemoved(song.uuid)}
                        />
                    )
                }}
            />

            {menu && (
                <CollectionMenu
                    pos={menu.pos}
                    onClose={() => setMenu(null)}
                    songs={menu.songs}
                    source={source(menu.pl)}
                    share={{ kind: 'playlist', id: menu.pl.id }}
                    after={menu.header ? [
                        { label: 'Rename', onSelect: openRename },
                        { label: 'Delete', danger: true, onSelect: () => { void handleDelete() } },
                    ] : [
                        { label: 'Rename', onSelect: () => { void startRename(menu.pl) } },
                        { label: 'Open', onSelect: () => { void openModal(menu.pl) } },
                        { label: 'Delete', danger: true, onSelect: () => { void deleteFromMenu(menu.pl) } },
                    ]}
                />
            )}
        </div>
    )
}
