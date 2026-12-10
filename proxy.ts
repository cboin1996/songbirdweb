import { NextResponse } from 'next/server'
import type { NextRequest } from 'next/server'
import { routes } from '@/app/lib/routes'

// The same setting the app's server-side fetches use (app/lib/data.ts); the old
// NEXT_PUBLIC_API_HOST stays as a fallback for deployments that set only that.
const API_BASE = process.env.API_BASE_URL ?? `http://${process.env.NEXT_PUBLIC_API_HOST ?? 'localhost'}:8000`

// Set on the redirect that follows a refresh on a song download (see the refresh below).
const DOWNLOAD_RETRY_COOKIE = 'sb-dl-refreshed'

function isExpired(token: string): boolean {
  try {
    const raw = token.split('.')[1].replace(/-/g, '+').replace(/_/g, '/')
    const { exp } = JSON.parse(atob(raw))
    return exp * 1000 < Date.now()
  } catch {
    return true
  }
}

// The API rotates the refresh token (once it is over a minute old) and sets both cookies.
// Hand its Set-Cookie lines to the browser exactly as sent (they carry the
// Max-Age and flags the API chose) and remember each cookie's new value so the
// page being rendered sees the same cookies the browser will hold.
// Resolves to the Set-Cookie lines, or null when the API rejects the session
// (401/403). Throws on anything else.
async function refreshSession(refreshToken: string): Promise<string[] | null> {
  const res = await fetch(`${API_BASE}/v1/auth/refresh`, {
    method: 'POST',
    headers: { Cookie: `refresh_token=${refreshToken}` },
  })
  if (res.status === 401 || res.status === 403) return null
  if (!res.ok) throw new Error(`refresh failed: ${res.status}`)
  const lines = res.headers.getSetCookie()
  // An ok answer that sets no access cookie is the API misbehaving, not a
  // rejected session: treat it like a failure so nobody is signed out for it.
  if (!lines.some(line => line.startsWith('access_token='))) {
    throw new Error('refresh answered ok without an access cookie')
  }
  return lines
}

function cookieNameAndValue(setCookie: string): [string, string] {
  const pair = setCookie.split(';')[0]
  const eq = pair.indexOf('=')
  return [pair.slice(0, eq), pair.slice(eq + 1)]
}

export async function proxy(request: NextRequest) {
  const accessToken = request.cookies.get('access_token')
  const refreshToken = request.cookies.get('refresh_token')
  const isLoginPage = request.nextUrl.pathname === routes.home
  const isSharePage = request.nextUrl.pathname.startsWith('/share/')
  const isOfflinePage = request.nextUrl.pathname === '/offline'
  const isAuthApi = request.nextUrl.pathname.startsWith('/v1/auth/')
  // /v1/share/<token>/{info,download} are anon-accessible by design;
  // proxy must let them through for unauthed visitors clicking
  // a share link's download button. (POST /v1/share/songs/<id> for
  // creators is auth-gated by the API itself.)
  const isShareApi = request.nextUrl.pathname.startsWith('/v1/share/')
  const isDownloadFile = request.nextUrl.pathname.startsWith('/v1/download/')

  const validToken = accessToken && !isExpired(accessToken.value)

  if (validToken && isLoginPage) return NextResponse.redirect(new URL(routes.download, request.url))
  if (validToken) return NextResponse.next()
  if (isLoginPage || isSharePage || isOfflinePage || isAuthApi || isShareApi) return NextResponse.next()

  if (refreshToken) {
    let setCookies: string[] | null = null
    try {
      setCookies = await refreshSession(refreshToken.value)
    } catch {
      // The API is failing or unreachable: that says nothing about the
      // session, so do not sign anyone out. Matches data.ts.
      return NextResponse.next()
    }
    if (setCookies) {
      // Song downloads are proxied by a rewrite (next.config.ts), and Next drops the
      // proxy's response headers on a proxied rewrite, so the rotated cookies would
      // never reach the browser. Send the browser back to the same URL with them instead;
      // the repeat request has a valid access cookie and goes straight to the rewrite.
      // The marker cookie keeps a browser that refuses cookies from looping: with it
      // present the request carries on as before (authenticated, cookies not delivered).
      if (isDownloadFile && request.cookies.has(DOWNLOAD_RETRY_COOKIE)) {
        console.warn('download: the browser did not keep the refreshed session cookies; carrying on without the redirect')
      }
      if (isDownloadFile && !request.cookies.has(DOWNLOAD_RETRY_COOKIE)) {
        const redirect = NextResponse.redirect(request.url)
        for (const line of setCookies) redirect.headers.append('set-cookie', line)
        redirect.headers.append('set-cookie', `${DOWNLOAD_RETRY_COOKIE}=1; Max-Age=30; Path=/; SameSite=lax${request.nextUrl.protocol === 'https:' ? '; Secure' : ''}`)
        return redirect
      }
      const rotated = new Map(setCookies.map(cookieNameAndValue))
      const cookieStr = [
        ...request.cookies.getAll().filter(c => !rotated.has(c.name)).map(c => `${c.name}=${c.value}`),
        ...Array.from(rotated, ([name, value]) => `${name}=${value}`),
      ].join('; ')
      const requestHeaders = new Headers(request.headers)
      requestHeaders.set('cookie', cookieStr)
      const response = NextResponse.next({ request: { headers: requestHeaders } })
      for (const line of setCookies) response.headers.append('set-cookie', line)
      return response
    }
  }

  return NextResponse.redirect(new URL(routes.home, request.url))
}

export const config = {
  // API paths are skipped except song downloads: audio has no client-side 401
  // recovery (a resume after a long pause fetches ranges with no visibility event
  // first), so an expired session is still refreshed on that request. Other API
  // calls use the client's single-flight refresh.
  matcher: ['/((?!_next/static|_next/image|favicon.ico|sw.js|manifest.json|apple-touch-icon.*\\.png|icon-.*\\.png|v1/(?!download/)).*)'],
}
