'use client'
import { useEffect, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { AlbumProps, matchStoreAlbums } from "../lib/data";
import Album from "./album";
import { useRouter, useSearchParams } from "next/navigation";
import { routes } from "../lib/routes";
import { ITUNES_MAX } from "../lib/show-more";
export default function Albums({ albums }: { albums: AlbumProps[] }) {
    const searchParams = useSearchParams()

    const noActiveIndex = -1
    const [activeIndex, setActiveIndex] = useState(noActiveIndex);
    const router = useRouter()
    const { data: matches = [], isPending: matchPending } = useQuery({
        queryKey: ['album-store-match', albums.map(a => a.collectionId)],
        queryFn: () => matchStoreAlbums(albums),
        enabled: albums.length > 0,
        retry: false,
    })
    const matchOf = (a: AlbumProps) => matches.find(m => m.provider_id === String(a.collectionId))

    // trigger handleSongSelection() on index selection change
    async function goToSongs() {
        // An album on songbird opens its page, so the choice waits for the match.
        if (noActiveIndex === activeIndex || (matchPending && albums.length > 0)) {
            return
        }
        const params = new URLSearchParams(searchParams)
        const activeAlbum = albums[activeIndex]
        // Songs of it on songbird: the album's page, checked against this iTunes album.
        const match = matchOf(activeAlbum)
        if (match) {
            params.delete('limit')
            params.set('mode', 'album')
            params.set('album', match.album_id)
            params.set('itunes', String(activeAlbum.collectionId))
            router.push(`${routes.downloadAlbum}?${params.toString()}`)
            return
        }
        params.set('query', activeAlbum.collectionId.toString())
        params.set('lookup', "true")
        params.set('mode', "song")
        params.set('limit', String(Math.min(activeAlbum.trackCount, ITUNES_MAX)))
        router.push(`${routes.downloadSong}?${params.toString()}`)
    }

    useEffect(() => {
        goToSongs()
    }, [activeIndex, matchPending])



    return (
        <div>
           <div className="grid grid-cols-1 2xl:grid-cols-4 xl:grid-cols-3 lg:grid-cols-2 gap-2 md:gap-8 rounded-2xl justify-items-stretch py-2">
                {
                    albums.length > 0 ? (
                    albums.map((
                        album: AlbumProps, i) => <Album key={i} album={album} match={matchOf(album)} selected={activeIndex === i} onClick={() => setActiveIndex(i)}></Album>
                    )
                    ) :
                    (
                        <p className="text-gray-400 text-sm">no iTunes matches</p>
                    )
                }
            </div>
        </div>
    );
} 
