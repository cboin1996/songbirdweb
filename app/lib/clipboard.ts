/**
 * Copy text. The Clipboard API fails on mobile when an await before it used
 * up the tap's user gesture; a hidden input and execCommand still work there.
 */
export async function copyText(text: string): Promise<void> {
    try {
        await navigator.clipboard.writeText(text)
    } catch {
        const el = document.createElement('input')
        el.value = text
        el.style.position = 'fixed'
        el.style.opacity = '0'
        document.body.appendChild(el)
        el.select()
        document.execCommand('copy')
        document.body.removeChild(el)
    }
}

export function shareUrl(token: string): string {
    return `${window.location.origin}/share/${token}`
}
