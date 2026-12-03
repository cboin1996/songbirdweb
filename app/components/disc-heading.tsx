import type { DiscHeading } from '../lib/library-grouping'

export const DISC_HEADING_H = 32

/** The line above a disc's songs in an album pop-up. */
export default function DiscHeadingRow({ disc, count }: DiscHeading) {
    return (
        <div data-testid="disc-heading" style={{ height: DISC_HEADING_H }} className="flex items-end justify-between gap-3 px-4 pb-1 text-xs text-gray-400 select-none">
            <span className="font-semibold">{disc}</span>
            <span>{count}</span>
        </div>
    )
}
