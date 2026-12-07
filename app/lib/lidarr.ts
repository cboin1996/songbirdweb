// Plain-language words and numbers for Lidarr album requests (see songbirdapi
// docs/API.md "lidarr"). Pure functions; the page components only lay them out.

export type LidarrStatus = 'searching' | 'downloading' | 'importing' | 'imported' | 'failed'
export type LidarrReason = 'no_releases' | 'all_rejected' | 'download_failed' | 'import_failed' | 'lidarr_error'

/** How long the API makes a requester wait between retries, and between checks. */
export const COOLDOWN_MINUTES = 30

const LABELS: Record<LidarrStatus, string> = {
    searching: 'searching',
    downloading: 'downloading',
    importing: 'adding to songbird',
    imported: 'on songbird',
    failed: 'failed',
}

export function statusLabel(status: LidarrStatus): string {
    return LABELS[status] ?? status
}

const REASONS: Record<LidarrReason, string> = {
    no_releases: 'No torrents found for this album on any indexer.',
    all_rejected: 'Torrents were found, but none usable.',
    download_failed: 'The download failed.',
    import_failed: "The files couldn't be added to Songbird.",
    lidarr_error: 'Lidarr ran into a problem.',
}

export function reasonText(reason: LidarrReason | null | undefined): string {
    return reason ? REASONS[reason] ?? reason : ''
}

export function isOpen(status: LidarrStatus): boolean {
    return status === 'searching' || status === 'downloading' || status === 'importing'
}

const KB = 1024
const MB = KB * 1024
const GB = MB * 1024

function oneDecimal(n: number): string {
    return Number.isInteger(n) ? String(n) : n.toFixed(1)
}

export function formatSpeed(bytesPerSecond: number | null | undefined): string {
    if (bytesPerSecond == null) return ''
    if (bytesPerSecond >= MB) return `${oneDecimal(Math.round(bytesPerSecond / MB * 10) / 10)} MB/s`
    return `${oneDecimal(Math.round(bytesPerSecond / KB * 10) / 10)} KB/s`
}

export function formatEta(seconds: number | null | undefined): string {
    if (seconds == null) return ''
    if (seconds < 60) return 'under a minute'
    if (seconds < 3600) return `${Math.round(seconds / 60)} min`
    return `${Math.round(seconds / 3600)} h`
}

export function formatSize(bytes: number | null | undefined): string {
    if (bytes == null) return ''
    if (bytes >= GB) return `${(bytes / GB).toFixed(1)} GB`
    return `${Math.round(bytes / MB)} MB`
}

/** Minutes until a retry or check opens again after one at `last` (0: open now). */
export function cooldownMinutes(last: string | null | undefined, now: number = Date.now()): number {
    if (!last) return 0
    const left = Date.parse(last) + COOLDOWN_MINUTES * 60_000 - now
    return left > 0 ? Math.ceil(left / 60_000) : 0
}

export interface TrackCounts {
    tracks_total: number
    tracks_imported: number
    tracks_existing: number
    tracks_private: number
    partial?: { have: number; of: number } | null
}

export function trackSummary(t: TrackCounts): string {
    const parts: string[] = []
    if (t.tracks_imported) parts.push(`${t.tracks_imported} added`)
    if (t.tracks_existing) parts.push(`${t.tracks_existing} already on songbird`)
    if (t.tracks_private) parts.push(`${t.tracks_private} ${t.tracks_private === 1 ? 'needs' : 'need'} tags`)
    const done = parts.join(', ')
    if (t.partial) return [done, `${t.partial.have} of ${t.partial.of} tracks`].filter(Boolean).join(' · ')
    return done || (t.tracks_total ? `${t.tracks_total} tracks` : '')
}

/** What to tell the user when an action came back with this status code. */
export function errorText(status: number): string {
    switch (status) {
        case 503: return 'Music search is busy, try again in a minute.'
        case 429: return 'Done recently, try again later.'
        case 409: return 'Already downloaded, or waiting on an admin.'
        case 403: return 'Only the requester or an admin can do that.'
        case 404: return 'Not found.'
        default: return 'Something went wrong, try again.'
    }
}

/** A failed album search. Lidarr fails some searches outright, and an album link always works. */
export function searchErrorText(status: number): string {
    if (status !== 503) return errorText(status)
    return "Music search is busy or couldn't read that search. Try other words, or paste the album's MusicBrainz link."
}
