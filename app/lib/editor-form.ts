// The editor's form compared with the song as last saved. Pure.
import { artworkUrl, type AlbumChoice, type ArtworkChoice, type Properties } from './data'

export type EditorField = 'trackName' | 'artistName' | 'album' | 'genre' | 'releaseDate' | 'track' | 'disc' | 'artwork'

const FIELD_KEYS: [EditorField, (keyof Properties)[]][] = [
    ['trackName', ['trackName']],
    ['artistName', ['artistName']],
    ['album', ['collectionName', 'collectionArtistName']],
    ['genre', ['primaryGenreName']],
    ['releaseDate', ['releaseDate']],
    ['track', ['trackNumber', 'trackCount']],
    ['disc', ['discNumber', 'discCount']],
]

/** The form fields holding what the API says a song still lacks for publishing ("artwork" included). */
export function missingEditorFields(missing: string[]): Set<EditorField> {
    const out = new Set<EditorField>()
    for (const name of missing) {
        if (name === 'artwork') { out.add('artwork'); continue }
        const field = FIELD_KEYS.find(([, keys]) => keys.includes(name as keyof Properties))?.[0]
        if (field) out.add(field)
    }
    return out
}

/** The API's own art address, as older drafts hold it: it means "the art the song already has". */
export function isApiArtUrl(url: string | null | undefined): boolean {
    if (!url) return false
    const absolute = /^[a-z][a-z0-9+.-]*:\/\/[^/]*(\/[^?#]*)?/i.exec(url)
    return API_ART_PATH.test(absolute ? absolute[1] ?? '' : url)
}

/** The API's art routes, on whatever origin. */
const API_ART_PATH = /^\/v1\/(songs\/[^/]+\/artwork|share\/.+\/artwork|edit\/staged-artwork)(\/|$)/

/** An address the API will fetch art from. */
export function isSavableArtUrl(url: string): boolean {
    return /^https:\/\/[^/\s]+/i.test(url) && !isApiArtUrl(url)
}

/** A loaded draft's overrides, without an API art address standing in for new art. */
export function cleanDraftOverrides(overrides: Properties, saved: Properties): Properties {
    return isApiArtUrl(overrides.artworkUrl100) ? { ...overrides, artworkUrl100: saved.artworkUrl100 } : overrides
}

/** The overrides to send: a half-typed or unusable art address would have the API refuse the whole request. */
export function overridesToSend(overrides: Properties | null, saved: Properties): Properties | null {
    if (!overrides) return null
    const url = overrides.artworkUrl100
    if (!url || url === saved.artworkUrl100 || isSavableArtUrl(url)) return overrides
    return { ...overrides, artworkUrl100: saved.artworkUrl100 }
}

// A field never filled in, an emptied text box and an emptied number box are the same.
const value = (v: unknown) => (v === undefined || v === null || v === 0 ? '' : v)

export function changedFields(current: Properties, artwork: ArtworkChoice | null, saved: Properties): Set<EditorField> {
    const out = new Set<EditorField>()
    for (const [field, keys] of FIELD_KEYS) {
        if (keys.some(k => value(current[k]) !== value(saved[k]))) out.add(field)
    }
    const url = current.artworkUrl100
    if (artwork || (url !== saved.artworkUrl100 && !!url && isSavableArtUrl(url))) out.add('artwork')
    return out
}

/** The API edits public songs and your own; another user's private song only plays. */
export function canEditSong(ownerId: string | null | undefined, userId: string): boolean {
    return !ownerId || !userId || ownerId === userId
}

/** What the editor holds that a search result can fill. */
export interface EditorForm {
    props: Properties
    artwork: ArtworkChoice | null
    album: AlbumChoice | null
}

export type FindHit =
    | { source: 'songbird'; songId: string; albumId: string | null; artworkCached: boolean; artworkVersion?: number | null; properties: Properties }
    | { source: 'itunes'; properties: Properties }

export function hitArtwork(hit: FindHit): ArtworkChoice | null {
    if (hit.source === 'songbird' && hit.artworkCached) return { source: 'song', value: hit.songId }
    const url = hit.properties.artworkUrl100 ?? ''
    return isSavableArtUrl(url) ? { source: 'url', value: artworkUrl(url, 600) } : null
}

/** "Use artwork": the result's artwork and nothing else. */
export function applyArtwork(form: EditorForm, hit: FindHit, saved: Properties): EditorForm {
    const artwork = hitArtwork(hit)
    // A typed address would compete with the pick.
    return artwork ? { ...form, artwork, props: { ...form.props, artworkUrl100: saved.artworkUrl100 } } : form
}

const FILLED = ['trackName', 'artistName', 'primaryGenreName', 'releaseDate', 'trackNumber', 'trackCount', 'discNumber', 'discCount'] as const

function albumOf(hit: FindHit, artist: string): AlbumChoice {
    if (hit.source === 'songbird') return hit.albumId ? { id: hit.albumId } : { name: hit.properties.collectionName, artist }
    const id = String(hit.properties.collectionId ?? '')
    return { name: hit.properties.collectionName, artist, ...(/^\d{1,20}$/.test(id) ? { provider_id: id } : {}) }
}

/** "Use all": every tag the result has, its album and its artwork. A tag it lacks is left alone. */
export function applyAll(form: EditorForm, hit: FindHit, saved: Properties): EditorForm {
    const from = hit.properties
    const filled = Object.fromEntries(FILLED.filter(k => value(from[k]) !== '').map(k => [k, from[k]]))
    let props: Properties = { ...form.props, ...filled }
    let album = form.album
    if (from.collectionName) {
        const artist = from.collectionArtistName || from.artistName
        props = { ...props, collectionName: from.collectionName, collectionArtistName: artist }
        album = albumOf(hit, artist)
    }
    return applyArtwork({ ...form, props, album }, hit, saved)
}

/** Takes a fill back, keeping anything edited since it. */
export function undoFill(current: EditorForm, before: EditorForm, after: EditorForm): EditorForm {
    const props = { ...current.props }
    const revert = <K extends keyof Properties>(k: K) => {
        if (after.props[k] !== before.props[k] && props[k] === after.props[k]) props[k] = before.props[k]
    }
    for (const k of Object.keys(after.props) as (keyof Properties)[]) revert(k)
    return {
        props,
        artwork: current.artwork === after.artwork ? before.artwork : current.artwork,
        album: current.album === after.album ? before.album : current.album,
    }
}
