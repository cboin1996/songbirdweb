'use client'
import { useState } from 'react'

const MESSAGES: Record<number, string> = {
    413: 'too large, download per song',
    429: 'busy, try again in a minute',
    404: 'this link is gone',
    410: 'this link has expired',
}

// `?zip=` on the share page: the API sent a browser back after refusing the zip.
const REFUSALS: Record<string, string> = { busy: MESSAGES[429], 'too-large': MESSAGES[413] }

/**
 * "Download all": asks the API whether a zip would start now, so a refusal
 * shows here instead of as a failed download, then starts it.
 */
export default function DownloadAll({ token, refusal }: { token: string; refusal?: string }) {
    const [message, setMessage] = useState<string | null>((refusal && REFUSALS[refusal]) || null)
    const [checking, setChecking] = useState(false)

    async function start() {
        setChecking(true)
        setMessage(null)
        try {
            const zip = `/v1/share/${encodeURIComponent(token)}/zip`
            const res = await fetch(`${zip}/check`)
            if (res.status === 204) {
                window.location.href = zip
                return
            }
            setMessage(MESSAGES[res.status] ?? 'could not start the download')
        } catch {
            setMessage('could not start the download')
        } finally {
            setChecking(false)
        }
    }

    return (
        <div className="flex flex-col gap-1">
            <button
                type="button"
                onClick={() => { void start() }}
                disabled={checking}
                data-testid="share-download-all"
                className="self-start text-sm font-medium px-4 py-2 rounded-full bg-sky-500 text-white hover:bg-sky-400 disabled:opacity-50"
            >
                Download all
            </button>
            {message && <p data-testid="share-download-all-message" className="text-xs text-gray-400">{message}</p>}
        </div>
    )
}
