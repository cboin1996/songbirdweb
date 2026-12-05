import { applyAll, applyArtwork, canEditSong, changedFields, missingEditorFields, cleanDraftOverrides, hitArtwork, isApiArtUrl, isSavableArtUrl, overridesToSend, undoFill, type EditorForm, type FindHit } from '../app/lib/editor-form'
import type { Properties } from '../app/lib/data'

const SAVED = {
    trackName: 'Dreams', artistName: 'Fleetwood Mac', collectionName: 'Rumours', collectionArtistName: 'Fleetwood Mac',
    artworkUrl100: 'https://is1-ssl.mzstatic.com/a/100x100bb.jpg', primaryGenreName: 'Rock',
    trackNumber: 2, trackCount: 11, discNumber: 1, discCount: 1, releaseDate: '1977', releaseDateKey: '', collectionId: '',
} as Properties

const changed = (patch: Partial<Properties>, artwork: Parameters<typeof changedFields>[1] = null) =>
    [...changedFields({ ...SAVED, ...patch }, artwork, SAVED)].sort()

describe('changedFields', () => {
    test('nothing changed', () => {
        expect(changed({})).toEqual([])
    })
    test('names each changed field', () => {
        expect(changed({ trackName: 'x', artistName: 'y', primaryGenreName: 'Pop', releaseDate: '1978' }))
            .toEqual(['artistName', 'releaseDate', 'genre', 'trackName'].sort())
    })
    test('album covers its name and artist; track and disc cover number and count', () => {
        expect(changed({ collectionName: 'Tusk' })).toEqual(['album'])
        expect(changed({ collectionArtistName: 'Various' })).toEqual(['album'])
        expect(changed({ trackCount: 12 })).toEqual(['track'])
        expect(changed({ discNumber: 2 })).toEqual(['disc'])
    })
    test('a missing value equals an empty field', () => {
        const saved = { ...SAVED, discNumber: undefined as unknown as number, releaseDate: undefined as unknown as string }
        expect([...changedFields({ ...saved, discNumber: 0, releaseDate: '' }, null, saved)]).toEqual([])
    })
    test('chosen artwork or a new artwork URL is changed artwork', () => {
        expect(changed({}, { source: 'staged', value: 'abc' })).toEqual(['artwork'])
        expect(changed({ artworkUrl100: 'https://example.com/b.jpg' })).toEqual(['artwork'])
    })
    test('an address that will not be saved is not changed artwork', () => {
        expect(changed({ artworkUrl100: 'http://example.com/b.jpg' })).toEqual([])
    })
})

describe('artwork addresses', () => {
    test('API art addresses', () => {
        expect(isApiArtUrl('/v1/songs/a/artwork')).toBe(true)
        expect(isApiArtUrl('http://localhost:8000/v1/songs/a/artwork')).toBe(true)
        expect(isApiArtUrl(SAVED.artworkUrl100)).toBe(false)
        // Another site's own /v1/ path is just an address.
        expect(isApiArtUrl('https://cdn.example.com/v1/images/cover.jpg')).toBe(false)
        expect(isApiArtUrl('')).toBe(false)
    })
    test('only https addresses are saved', () => {
        expect(isSavableArtUrl('https://example.com/a.jpg')).toBe(true)
        for (const bad of ['http://example.com/a.jpg', 'https:', 'https://', 'example.com/a.jpg', 'h', '/v1/songs/a/artwork', 'https://h/v1/songs/a/artwork'])
            expect(isSavableArtUrl(bad)).toBe(false)
    })
    test('an old draft with the API art address keeps the saved one', () => {
        expect(cleanDraftOverrides({ ...SAVED, trackName: 'x', artworkUrl100: '/v1/songs/a/artwork' }, SAVED))
            .toEqual({ ...SAVED, trackName: 'x' })
    })
    test('what is sent drops an address the API would refuse, and keeps a pasted or cleared one', () => {
        expect(overridesToSend({ ...SAVED, artworkUrl100: 'http://x/a.jpg' }, SAVED)?.artworkUrl100).toBe(SAVED.artworkUrl100)
        expect(overridesToSend({ ...SAVED, artworkUrl100: 'https://x.com/a.jpg' }, SAVED)?.artworkUrl100).toBe('https://x.com/a.jpg')
        expect(overridesToSend({ ...SAVED, artworkUrl100: '' }, SAVED)?.artworkUrl100).toBe('')
        expect(overridesToSend(null, SAVED)).toBeNull()
    })
})

test('public songs and your own can be edited, another user\'s private song cannot', () => {
    expect(canEditSong(null, 'me')).toBe(true)
    expect(canEditSong('me', 'me')).toBe(true)
    expect(canEditSong('them', 'me')).toBe(false)
    // Who you are is not known yet: the server still decides.
    expect(canEditSong('them', '')).toBe(true)
})

const FORM = { props: SAVED, artwork: null, album: null } as EditorForm
const OTHER = {
    ...SAVED, trackName: 'The Chain', artistName: 'FM', collectionName: 'Greatest Hits', collectionArtistName: '',
    primaryGenreName: 'Pop', releaseDate: '1988-11-21T08:00:00Z', trackNumber: 4, trackCount: 16, discNumber: 1, discCount: 2,
    artworkUrl100: 'https://is1-ssl.mzstatic.com/b/100x100bb.jpg', collectionId: 202,
} as unknown as Properties
const ITUNES: FindHit = { source: 'itunes', properties: OTHER }
const SONGBIRD: FindHit = { source: 'songbird', songId: 'song-2', albumId: 'album-2', artworkCached: true, properties: OTHER }

describe('filling from a search result', () => {
    test('use artwork changes only the artwork', () => {
        expect(applyArtwork({ ...FORM, props: { ...SAVED, trackName: 'mine' } }, SONGBIRD, SAVED))
            .toEqual({ props: { ...SAVED, trackName: 'mine' }, album: null, artwork: { source: 'song', value: 'song-2' } })
    })
    test('iTunes artwork is asked for large, and replaces a typed address', () => {
        const typed = { ...FORM, props: { ...SAVED, artworkUrl100: 'https://x.com/a.jpg' } }
        expect(applyArtwork(typed, ITUNES, SAVED)).toEqual({
            props: SAVED, album: null,
            artwork: { source: 'url', value: 'https://is1-ssl.mzstatic.com/b/600x600bb.jpg' },
        })
    })
    test('a songbird song without cached art offers its address, or nothing', () => {
        expect(hitArtwork({ ...SONGBIRD, artworkCached: false })?.source).toBe('url')
        expect(hitArtwork({ ...SONGBIRD, artworkCached: false, properties: { ...OTHER, artworkUrl100: '' } })).toBeNull()
    })
    test('use all fills every tag and the artwork', () => {
        const out = applyAll(FORM, ITUNES, SAVED)
        expect(out.props).toEqual({
            ...SAVED, trackName: 'The Chain', artistName: 'FM', collectionName: 'Greatest Hits', collectionArtistName: 'FM',
            primaryGenreName: 'Pop', releaseDate: '1988-11-21T08:00:00Z', trackNumber: 4, trackCount: 16, discCount: 2,
        })
        expect(out.artwork?.source).toBe('url')
        expect(out.album).toEqual({ name: 'Greatest Hits', artist: 'FM', provider_id: '202' })
        expect([...changedFields(out.props, out.artwork, SAVED)].sort())
            .toEqual(['album', 'artistName', 'artwork', 'disc', 'genre', 'releaseDate', 'track', 'trackName'])
    })
    test('use all from songbird joins that song’s album', () => {
        expect(applyAll(FORM, SONGBIRD, SAVED).album).toEqual({ id: 'album-2' })
    })
    test('a result’s empty tags keep what the form has, album included', () => {
        const bare: FindHit = { source: 'itunes', properties: { ...OTHER, collectionName: '', primaryGenreName: '', trackNumber: 0, artworkUrl100: '' } }
        const out = applyAll(FORM, bare, SAVED)
        expect(out.props.collectionName).toBe('Rumours')
        expect(out.props.collectionArtistName).toBe('Fleetwood Mac')
        expect(out.props.primaryGenreName).toBe('Rock')
        expect(out.props.trackNumber).toBe(2)
        expect(out.album).toBeNull()
        expect(out.artwork).toBeNull()
    })
    test('undo puts back what the fill changed and keeps edits made since', () => {
        const after = applyAll(FORM, ITUNES, SAVED)
        expect(undoFill(after, FORM, after)).toEqual(FORM)
        const edited = { ...after, props: { ...after.props, primaryGenreName: 'Folk' } }
        expect(undoFill(edited, FORM, after)).toEqual({ ...FORM, props: { ...SAVED, primaryGenreName: 'Folk' } })
    })
})

describe('missingEditorFields', () => {
    test('the API\'s missing fields, as the form fields that hold them', () => {
        expect([...missingEditorFields(['trackName', 'artistName', 'collectionName', 'primaryGenreName', 'releaseDate', 'trackNumber', 'artwork'])].sort())
            .toEqual(['album', 'artistName', 'artwork', 'genre', 'releaseDate', 'track', 'trackName'])
    })

    test('nothing missing, or a field the form does not show', () => {
        expect([...missingEditorFields([])]).toEqual([])
        expect([...missingEditorFields(['somethingNew'])]).toEqual([])
    })
})
