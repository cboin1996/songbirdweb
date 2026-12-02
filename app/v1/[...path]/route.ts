import { NextRequest, NextResponse } from 'next/server'

const API_BASE = process.env.API_BASE_URL ?? 'http://localhost:8000'

async function proxyImpl(req: NextRequest) {
    const path = req.nextUrl.pathname
    const search = req.nextUrl.search
    const target = `${API_BASE}${path}${search}`

    const headers = new Headers()
    const cookie = req.headers.get('cookie')
    if (cookie) headers.set('cookie', cookie)
    const auth = req.headers.get('authorization')
    if (auth) headers.set('authorization', auth)
    // Seeking and resuming audio ask for byte ranges and revalidate with etags;
    // without these the API sends the whole file every time.
    for (const name of ['range', 'if-range', 'if-none-match', 'if-modified-since']) {
        const v = req.headers.get(name)
        if (v) headers.set(name, v)
    }
    const contentType = req.headers.get('content-type') ?? ''

    const hasBody = req.method !== 'GET' && req.method !== 'HEAD'
    // For multipart, parse via formData() and let fetch regenerate the boundary.
    // For everything else, buffer the body (avoids stream races on parallel requests).
    let body: BodyInit | undefined
    if (hasBody) {
        if (contentType.startsWith('multipart/')) {
            body = await req.formData()
        } else {
            body = await req.arrayBuffer()
            if (contentType) headers.set('content-type', contentType)
        }
    }
    // The browser closing the download aborts req.signal; passing it on stops
    // the API building the rest (a shared collection's zip holds a slot).
    const res = await fetch(target, { method: req.method, headers, body, signal: req.signal })

    // Forward headers that affect how the browser handles the response.
    // 'content-disposition' makes downloads save to disk instead of playing
    // inline; range/accept-ranges are required for media seeking.
    // content-length is forwarded below only when the body is sent as is.
    const FORWARD_HEADERS = [
        'set-cookie',
        'content-type',
        'content-disposition',
        'content-range',
        'accept-ranges',
        'cache-control',
        'etag',
        'last-modified',
    ]
    const resHeaders = new Headers()
    for (const name of FORWARD_HEADERS) {
        const v = res.headers.get(name)
        if (v) resHeaders.set(name, v)
    }

    // Next measures a streamed body itself, so a length is only passed on when
    // it still describes the bytes sent: fetch() decompresses a gzip/br body,
    // which makes the upstream length wrong and can break the response.
    const length = res.headers.get('content-length')
    if (length && !res.headers.get('content-encoding')) resHeaders.set('content-length', length)

    return new NextResponse(res.body, { status: res.status, headers: resHeaders })
}

async function proxy(req: NextRequest) {
    try {
        return await proxyImpl(req)
    } catch (err) {
        console.error('[v1 proxy]', req.method, req.nextUrl.pathname, err)
        return NextResponse.json(
            { detail: 'upstream unreachable' },
            { status: 502 },
        )
    }
}

export const GET = proxy
export const POST = proxy
export const PUT = proxy
export const PATCH = proxy
export const DELETE = proxy
