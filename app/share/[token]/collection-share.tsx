import Image from "next/image"
import type { ShareInfo } from "../../lib/data"
import DownloadAll from "./download-all"

/**
 * A shared album or playlist: its public songs as they are now, each with its
 * artwork and a download. Every URL is relative, through the app's /v1 proxy.
 */
export default function CollectionShare({ token, info, zipRefusal }: { token: string; info: ShareInfo; zipRefusal?: string }) {
    const songs = (info.songs ?? []).filter(s => s.properties)
    const first = songs[0]
    const art = (songId: string, size: 'thumb' | 'full', version?: number | null) =>
        `/v1/share/${encodeURIComponent(token)}/songs/${encodeURIComponent(songId)}/artwork/${size}/${version ?? 0}`
    const kindLabel = info.kind === 'album' ? 'Album' : 'Playlist'

    return (
        <main className="min-h-screen bg-gray-50 dark:bg-gray-950 p-4">
            <div className="max-w-xl mx-auto flex flex-col gap-6 py-6" data-testid="collection-share">
                <div className="flex items-end gap-4">
                    {first && (
                        <Image
                            src={art(first.song_id, 'full', first.artwork_updated_at)}
                            alt=""
                            width={128}
                            height={128}
                            className="rounded-xl shadow-lg shrink-0"
                            unoptimized
                        />
                    )}
                    <div className="min-w-0">
                        <p className="text-xs uppercase tracking-wide text-gray-400">{kindLabel}</p>
                        <h1 className="text-xl font-bold text-gray-900 dark:text-gray-100 truncate">{info.name}</h1>
                        {info.artist && <p className="text-sky-500 font-medium truncate">{info.artist}</p>}
                        <p className="text-sm text-gray-400">{songs.length === 1 ? '1 song' : `${songs.length} songs`}</p>
                    </div>
                </div>

                <DownloadAll token={token} refusal={zipRefusal} />

                <ol className="flex flex-col divide-y divide-gray-100 dark:divide-gray-800">
                    {songs.map((s, i) => (
                        <li key={s.song_id} data-testid="share-song-row" data-song-id={s.song_id} className="flex items-center gap-3 py-2">
                            <span className="w-6 text-right text-xs text-gray-400 shrink-0">{i + 1}</span>
                            <Image
                                src={art(s.song_id, 'thumb', s.artwork_updated_at)}
                                alt=""
                                width={40}
                                height={40}
                                className="rounded-md shrink-0"
                                unoptimized
                            />
                            <div className="min-w-0 flex-1">
                                <p className="text-sm font-medium text-gray-900 dark:text-gray-100 truncate">{s.properties?.trackName ?? 'Unknown'}</p>
                                <p className="text-xs text-gray-400 truncate">{s.properties?.artistName}</p>
                            </div>
                            <a
                                href={`/v1/share/${encodeURIComponent(token)}/songs/${encodeURIComponent(s.song_id)}/download`}
                                data-testid="share-song-download"
                                className="text-xs text-sky-500 hover:text-sky-400 shrink-0 px-2 py-1"
                            >
                                Download
                            </a>
                        </li>
                    ))}
                </ol>

                <p className="text-xs text-center text-gray-300 dark:text-gray-600">
                    shared via songbird · public songs only · expires {new Date(info.expires_at).toLocaleDateString()}
                </p>
            </div>
        </main>
    )
}
