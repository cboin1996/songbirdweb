'use client'
import { useEffect, useRef } from 'react'
import { useOnline } from '../lib/use-online'

/** While offline, a strip across the top; its height is --offline-banner-h, so pop-ups start below it (and below the navbar). */
export default function OfflineBanner() {
    const online = useOnline()
    const ref = useRef<HTMLDivElement>(null)
    useEffect(() => {
        const root = document.documentElement.style
        root.setProperty('--offline-banner-h', online ? '0px' : `${ref.current?.offsetHeight ?? 0}px`)
        return () => { root.removeProperty('--offline-banner-h') }
    }, [online])
    if (online) return null
    return (
        <div ref={ref} data-testid="offline-banner" className="fixed top-0 left-0 right-0 z-[9999] bg-sky-500/10 border-b border-sky-500/20 text-sky-500 text-center text-xs py-1 px-4">
            offline
        </div>
    )
}
