import { FaCompactDisc } from 'react-icons/fa'

/** An album cover from Lidarr's metadata (Cover Art Archive), or a placeholder. */
export default function LidarrCover({ url, size = 56 }: { url: string | null; size?: number }) {
    if (!url) {
        return (
            <div style={{ width: size, height: size }} className="shrink-0 rounded-md bg-gray-200 dark:bg-gray-800 flex items-center justify-center text-gray-400">
                <FaCompactDisc size={size / 2.5} />
            </div>
        )
    }
    return (
        // Covers come from many hosts Lidarr picks; next/image would need each one allow-listed.
        // eslint-disable-next-line @next/next/no-img-element
        <img src={url} alt="" width={size} height={size} loading="lazy" style={{ width: size, height: size }} className="shrink-0 rounded-md object-cover bg-gray-200 dark:bg-gray-800" />
    )
}
