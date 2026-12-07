'use client'
import Link from 'next/link'
import { useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import {
    checkLidarrRequest, fetchLidarrRequest, retryLidarrRequest, FetchError,
    type LidarrEvent, type LidarrRequest,
} from '../lib/data'
import {
    cooldownMinutes, errorText, formatEta, formatSize, formatSpeed, isOpen, reasonText,
    statusLabel, trackSummary, type LidarrStatus,
} from '../lib/lidarr'
import { queryKeys } from '../lib/query-keys'
import { routes } from '../lib/routes'
import { useUser } from '../lib/user-context'
import LidarrCover from './lidarr-cover'
import { buttonClass } from './button'

const POLL_MS = 5_000

const PILL: Record<LidarrStatus, string> = {
    searching: 'bg-amber-100 text-amber-700 dark:bg-amber-900/40 dark:text-amber-300',
    downloading: 'bg-sky-100 text-sky-700 dark:bg-sky-900/40 dark:text-sky-300',
    importing: 'bg-violet-100 text-violet-700 dark:bg-violet-900/40 dark:text-violet-300',
    imported: 'bg-emerald-100 text-emerald-700 dark:bg-emerald-900/40 dark:text-emerald-300',
    failed: 'bg-red-100 text-red-700 dark:bg-red-900/40 dark:text-red-300',
}

export function StatusPill({ status }: { status: LidarrStatus }) {
    return (
        <span data-testid="lidarr-status" data-status={status} className={`inline-block px-2 py-0.5 rounded-full text-xs font-medium whitespace-nowrap ${PILL[status]}`}>
            {statusLabel(status)}
        </span>
    )
}

/** One request: what's happening now, and on open its timeline and actions. */
export default function LidarrRequestCard({ request, defaultOpen = false, showRequester = false }: {
    request: LidarrRequest
    defaultOpen?: boolean
    showRequester?: boolean
}) {
    const [open, setOpen] = useState(defaultOpen)
    const d = request.detail ?? {}
    const progress = d.progress ?? null
    const live = [
        formatSpeed(d.speed_bps),
        d.peers != null && `${d.peers} ${d.peers === 1 ? 'peer' : 'peers'}`,
        d.seeders != null && `${d.seeders} seeders`,
        d.eta_s != null && `${formatEta(d.eta_s)} left`,
    ].filter(Boolean).join(' · ')
    const tracks = trackSummary({ ...request, partial: d.partial })
    return (
        <li data-testid="lidarr-request-card" data-request={request.id} className="rounded-lg border border-gray-100 dark:border-gray-800">
            <button type="button" onClick={() => setOpen(o => !o)} aria-expanded={open} className="w-full flex items-start gap-3 p-3 text-left">
                <LidarrCover url={request.cover_url} />
                <div className="flex flex-col min-w-0 flex-1 gap-0.5">
                    <div className="flex items-center gap-2 min-w-0">
                        <span className="font-medium truncate">{request.title}</span>
                        <StatusPill status={request.status} />
                    </div>
                    <span className="text-sm text-sky-500 truncate">
                        {request.artist}{request.year ? ` · ${request.year}` : ''}
                        {showRequester && (
                            <span className="text-gray-400">{request.from_lidarr ? ' · added in Lidarr' : request.requested_by ? ` · ${request.requested_by}` : ''}</span>
                        )}
                    </span>
                    {request.status === 'downloading' && progress != null && (
                        <div className="flex items-center gap-2" data-testid="lidarr-progress">
                            <div className="h-1.5 flex-1 rounded-full bg-gray-200 dark:bg-gray-800 overflow-hidden">
                                <div className={`h-full ${d.stalled ? 'bg-amber-500' : 'bg-sky-500'}`} style={{ width: `${progress}%` }} />
                            </div>
                            <span className="text-xs text-gray-500 tabular-nums">{`${progress}%`}</span>
                        </div>
                    )}
                    {live && request.status === 'downloading' && <span className="text-xs text-gray-500" data-testid="lidarr-live">{live}</span>}
                    {request.status === 'failed' && <span className="text-sm text-red-500" data-testid="lidarr-reason">{reasonText(request.reason)}</span>}
                    {d.problem && <span className="text-sm text-amber-600 dark:text-amber-400" data-testid="lidarr-problem">{d.problem}</span>}
                    {tracks && <span className="text-xs text-gray-500" data-testid="lidarr-tracks">{tracks}</span>}
                </div>
            </button>
            {open && <RequestDetail request={request} />}
        </li>
    )
}

function RequestDetail({ request }: { request: LidarrRequest }) {
    const { isAdmin, userId } = useUser()
    const queryClient = useQueryClient()
    const [message, setMessage] = useState('')
    const { data: full } = useQuery({
        queryKey: queryKeys.lidarrRequest(request.id),
        queryFn: () => fetchLidarrRequest(request.id),
        refetchInterval: q => (q.state.data && isOpen(q.state.data.status) ? POLL_MS : false),
    })
    const shown = full ?? request
    const d = shown.detail ?? {}
    // Only the requester and admins see who asked, so a name here means it's theirs or we're admin.
    const mayAct = isAdmin || (!!userId && shown.requested_by !== null && !shown.from_lidarr)

    function settle(next: LidarrRequest | undefined) {
        if (next) queryClient.setQueryData(queryKeys.lidarrRequest(request.id), next)
        queryClient.invalidateQueries({ queryKey: queryKeys.lidarrRequests })
    }
    const onError = (e: Error) => setMessage(errorText(e instanceof FetchError ? e.status ?? 0 : 0))
    const retry = useMutation({ mutationFn: () => retryLidarrRequest(request.id), onSuccess: r => { setMessage(''); settle(r) }, onError })
    const check = useMutation({ mutationFn: () => checkLidarrRequest(request.id), onSuccess: r => { setMessage(''); settle(r) }, onError })

    const retryWait = cooldownMinutes(shown.last_search_at)
    const checkWait = cooldownMinutes(shown.last_check_at)
    const canRetry = (shown.status !== 'imported' || !!d.partial) && !d.search_blocked
    const canCheck = shown.status === 'searching' || shown.status === 'failed'
    // Anyone who sees an imported album can open it: imports are shared.
    const openAlbum = !!shown.album_id && shown.status === 'imported'

    return (
        <div className="px-3 pb-3 flex flex-col gap-3" data-testid="lidarr-detail">
            {d.release?.title && (
                <p className="text-xs text-gray-500 break-all" data-testid="lidarr-release">
                    {[d.release.title, d.release.indexer, formatSize(d.release.size)].filter(Boolean).join(' · ')}
                </p>
            )}
            {!!d.rejections?.length && (
                <ul className="text-xs text-gray-500" data-testid="lidarr-rejections">
                    {d.rejections.map(r => <li key={r.reason}>{`${r.count} × ${r.reason}`}</li>)}
                </ul>
            )}
            {((mayAct && (canRetry || canCheck)) || openAlbum) && (
                <div className="flex flex-wrap items-center gap-2">
                    {mayAct && canRetry && (
                        <button type="button" data-testid="lidarr-retry" disabled={retry.isPending || retryWait > 0} onClick={() => retry.mutate()} className={buttonClass()}>
                            {retryWait > 0 ? `retry in ${retryWait} min` : d.partial ? 'search for the rest' : 'retry'}
                        </button>
                    )}
                    {mayAct && canCheck && (
                        <button type="button" data-testid="lidarr-check" disabled={check.isPending || checkWait > 0} onClick={() => check.mutate()} className={buttonClass()}>
                            {check.isPending ? 'checking indexers…' : checkWait > 0 ? `check in ${checkWait} min` : 'why nothing yet?'}
                        </button>
                    )}
                    {openAlbum && (
                        <Link href={`${routes.downloadAlbum}?mode=album&album=${shown.album_id}`} className={buttonClass('primary')} data-testid="lidarr-open-album">open album</Link>
                    )}
                </div>
            )}
            {d.partial && d.search_blocked && (
                <p className="text-xs text-amber-600 dark:text-amber-400" data-testid="lidarr-search-blocked">{d.search_blocked}</p>
            )}
            {message && <p className="text-sm text-red-500" data-testid="lidarr-action-error">{message}</p>}
            {shown.events && <Timeline events={shown.events} />}
        </div>
    )
}

function Timeline({ events }: { events: LidarrEvent[] }) {
    return (
        <ol className="border-l border-gray-200 dark:border-gray-800 pl-3 flex flex-col gap-1" data-testid="lidarr-timeline">
            {events.map((e, i) => (
                <li key={i} data-kind={e.kind} className="text-xs">
                    <span className="text-gray-400 tabular-nums">{e.at ? new Date(e.at).toLocaleString([], { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' }) : ''}</span>
                    <span className="text-gray-600 dark:text-gray-300">{` ${e.message}`}</span>
                </li>
            ))}
        </ol>
    )
}
