'use client'
import { useState } from 'react'

const MESSAGES: Record<number, string> = {
    413: 'too large, download per song',
    429: 'busy, try again in a minute',
    404: 'this link is gone',
    410: 'this link has expired',
}

/**
 * "Download all": asks the API whether a zip would start now, so a refusal
 * shows here instead of as a failed download, then starts it.
 */
export default function DownloadAll({ token }: { token: string }) {
    const [message, setMessage] = useState<string | null>(null)
    const [checking, setChecking] = useState(false)

    async function start() {
        setChecking(true)
        setMessage(null)
        try {
            const res = await fetch(`/v1/share/${token}/zip/check`)
            if (res.status === 204) {
                window.location.href = `/v1/share/${token}/zip`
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
