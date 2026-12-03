import { albumMatchesKey, groupAlbumsByLetter, groupSongsByGenre, groupSongsByLetter, letterKey, resolveAlbumKey, albumSections } from '../app/lib/library-grouping'
import type { LibrarySong } from '../app/lib/data'

const song = (uuid: string, p: Record<string, unknown>): LibrarySong =>
  ({ uuid, properties: { trackName: '', artistName: '', collectionName: '', ...p } } as unknown as LibrarySong)

const ids = (m: Map<string, LibrarySong[]>) => [...m.entries()].map(([k, v]) => [k, v.map(s => s.uuid)])

describe('albumSections', () => {
  it('numbers by track and heads a single disc with its count only', () => {
    const { numbers, headings } = albumSections([song('a', { trackNumber: 2, trackCount: 12 }), song('b', {})])
    expect([...numbers.values()]).toEqual(['2', ''])
    expect([...headings]).toEqual([['a', { disc: null, count: '2 of 12 tracks' }]])
  })

  it('heads each disc, with no total when the tags give none or it is all held', () => {
    const { numbers, headings } = albumSections([
      song('a', { trackNumber: 2 }),
      song('b', { trackNumber: 1, discNumber: 2, trackCount: 1 }),
    ])
    expect([...numbers.values()]).toEqual(['2', '1'])
    expect([...headings]).toEqual([['a', { disc: 'Disc 1', count: '1 track' }], ['b', { disc: 'Disc 2', count: '1 track' }]])
  })
})

describe('letterKey', () => {
  it('uppercases the first letter and files the rest under #', () => {
    expect(letterKey('banana')).toBe('B')
    expect(letterKey('  zed')).toBe('Z')
    expect(letterKey('7 rings')).toBe('#')
    expect(letterKey('')).toBe('#')
  })
})

describe('groupSongsByLetter', () => {
  const songs = [
    song('s1', { trackName: 'Zebra', artistName: 'Beta' }),
    song('s2', { trackName: '99 Problems', artistName: 'Alpha' }),
    song('s3', { trackName: 'apple', artistName: 'Beta' }),
    song('s4', { trackName: 'Apricot', artistName: 'Alpha' }),
  ]
  it('songs: by title, # last, groups in A..Z order', () => {
    expect(ids(groupSongsByLetter(songs, 'songs'))).toEqual([['A', ['s3', 's4']], ['Z', ['s1']], ['#', ['s2']]])
  })
  it('artists: by artist then title', () => {
    expect(ids(groupSongsByLetter(songs, 'artists'))).toEqual([['A', ['s2', 's4']], ['B', ['s3', 's1']]])
  })
  it('leaves out songs without properties and does not reorder its input', () => {
    const bare = { uuid: 'x' } as LibrarySong
    const input = [songs[0], bare]
    expect(ids(groupSongsByLetter(input, 'songs'))).toEqual([['Z', ['s1']]])
    expect(input.map(s => s.uuid)).toEqual(['s1', 'x'])
  })
})

describe('groupSongsByGenre', () => {
  it('genre then title, Unknown last', () => {
    const songs = [
      song('a', { trackName: 'B', primaryGenreName: 'Rock' }),
      song('b', { trackName: 'A' }),
      song('c', { trackName: 'C', primaryGenreName: 'Jazz' }),
      song('d', { trackName: 'A', primaryGenreName: 'Rock' }),
    ]
    expect(ids(groupSongsByGenre(songs))).toEqual([['Jazz', ['c']], ['Rock', ['d', 'a']], ['Unknown', ['b']]])
  })
})

describe('groupAlbumsByLetter', () => {
  it('orders disc by disc, each disc\'s untagged tracks after its numbered ones', () => {
    const album = (uuid: string, p: Record<string, unknown>) => song(uuid, { collectionId: '9', collectionName: 'Two', ...p })
    const grouped = groupAlbumsByLetter([
      album('d2t1', { discNumber: 2, trackNumber: 1 }),
      album('d1b', { discNumber: 1, trackName: 'B' }),
      album('d1t2', { discNumber: 1, trackNumber: 2 }),
      album('d1a', { discNumber: 1, trackName: 'A' }),
      album('t1', { trackNumber: 1 }),
    ])
    expect(grouped.get('T')![0].songs.map(s => s.uuid)).toEqual(['t1', 'd1t2', 'd1a', 'd1b', 'd2t1'])
  })


  it('groups tracks into albums in disc/track order, albums by name', () => {
    const songs = [
      song('t2', { collectionId: '2', collectionName: 'Zoo', artistName: 'Z', trackNumber: 2, discNumber: 1 }),
      song('t1', { collectionId: '2', collectionName: 'Zoo', artistName: 'Z', trackNumber: 1, discNumber: 1 }),
      song('u1', { collectionId: '1', collectionName: 'Ark', artistName: 'A', trackNumber: 1, discNumber: 1 }),
    ]
    const grouped = groupAlbumsByLetter(songs)
    expect([...grouped.keys()]).toEqual(['A', 'Z'])
    expect(grouped.get('Z')![0].songs.map(s => s.uuid)).toEqual(['t1', 't2'])
    expect(grouped.get('A')![0].name).toBe('Ark')
  })
})

// A song as the API returns it since albums became server data.
const onAlbum = (uuid: string, album: { id: string; name: string; artist: string } | null, p: Record<string, unknown> = {}): LibrarySong =>
  ({ ...song(uuid, p), album_id: album?.id ?? null, album: album ? { ...album, track_count: null } : null } as unknown as LibrarySong)

describe('groupAlbumsByLetter with server albums', () => {
  const abbey = { id: 'alb-1', name: 'Abbey Road', artist: 'The Beatles' }

  it('groups by album_id, whatever the tags say, and names the album from the server', () => {
    const grouped = groupAlbumsByLetter([
      onAlbum('a', abbey, { collectionName: 'Abbey Road', collectionId: '401186200', trackNumber: 1 }),
      onAlbum('b', abbey, { collectionName: 'Abbey Road (Remastered)', collectionId: '', trackNumber: 2 }),
    ])
    const albums = grouped.get('A')!
    expect(albums).toHaveLength(1)
    expect(albums[0].id).toBe('alb-1')
    expect(albums[0].name).toBe('Abbey Road')
    expect(albums[0].artistName).toBe('The Beatles')
    expect(albums[0].songs.map(s => s.uuid)).toEqual(['a', 'b'])
  })

  it('orders disc then track, with untagged tracks last by name', () => {
    const grouped = groupAlbumsByLetter([
      onAlbum('untagged-b', abbey, { trackName: 'Zed', trackNumber: 0 }),
      onAlbum('d2t1', abbey, { trackName: 'X', discNumber: 2, trackNumber: 1 }),
      onAlbum('untagged-a', abbey, { trackName: 'Apple' }),
      onAlbum('d1t2', abbey, { trackName: 'Y', discNumber: 1, trackNumber: 2 }),
      onAlbum('d1t1', abbey, { trackName: 'W', discNumber: 1, trackNumber: 1 }),
    ])
    expect(grouped.get('A')![0].songs.map(s => s.uuid)).toEqual(['d1t1', 'd1t2', 'untagged-a', 'untagged-b', 'd2t1'])
  })

  it('puts every song with no album in one unknown album', () => {
    const grouped = groupAlbumsByLetter([
      onAlbum('x', null, { artistName: 'One' }),
      onAlbum('y', null, { artistName: 'Two' }),
    ])
    const all = [...grouped.values()].flat()
    expect(all).toHaveLength(1)
    expect(all[0].name).toBe('Unknown album')
    expect(all[0].songs.map(s => s.uuid).sort()).toEqual(['x', 'y'])
  })

  it('falls back to the old tag key for a list stored before albums existed', () => {
    const grouped = groupAlbumsByLetter([
      song('a', { collectionId: '77', collectionName: 'Ark', artistName: 'A' }),
      song('b', { collectionId: '77', collectionName: 'Ark (Deluxe)', artistName: 'A' }),
      song('c', { collectionId: '', collectionName: 'Home', artistName: 'B' }),
    ])
    const all = [...grouped.values()].flat()
    expect(all.map(a => a.songs.map(s => s.uuid))).toEqual([['a', 'b'], ['c']])
  })
})

describe('resolveAlbumKey', () => {
  const albums = [...groupAlbumsByLetter([
    onAlbum('a', { id: 'alb-1', name: 'Abbey Road', artist: 'The Beatles' }, { collectionId: '401186200', collectionName: 'Abbey Road', artistName: 'The Beatles' }),
    onAlbum('h', { id: 'alb-2', name: 'Home Tapes', artist: 'Band' }, { collectionId: '', collectionName: 'Home Tapes', artistName: 'Band' }),
  ]).values()].flat()

  it('finds an album by its id', () => {
    expect(resolveAlbumKey(albums, 'alb-2')?.id).toBe('alb-2')
  })

  it('finds an album from an old link that used the iTunes album ID', () => {
    expect(resolveAlbumKey(albums, '401186200')?.id).toBe('alb-1')
  })

  it('finds an album from an old link that used the name and artist', () => {
    expect(resolveAlbumKey(albums, 'Home Tapes::Band')?.id).toBe('alb-2')
  })

  it('finds nothing for an unknown key', () => {
    expect(resolveAlbumKey(albums, 'nope')).toBeNull()
  })

  it('matches an old "now playing from" context to its album', () => {
    const abbey = albums.find(a => a.id === 'alb-1')!
    expect(albumMatchesKey(abbey, '401186200')).toBe(true)
    expect(albumMatchesKey(abbey, 'alb-1')).toBe(true)
    expect(albumMatchesKey(abbey, 'alb-2')).toBe(false)
  })
})

describe('titles with leading spaces', () => {
  it('sort by their first letter, so sections stay in alphabet order', () => {
    const m = groupSongsByLetter([
      song('z', { trackName: ' Zebra' }), song('y', { trackName: ' Yak' }),
      song('a', { trackName: 'Apple' }), song('n', { trackName: '7 up' }),
    ], 'songs')
    expect([...m.keys()]).toEqual(['A', 'Y', 'Z', '#'])
  })
})
