import { createServerClient } from '@supabase/ssr'
import { NextResponse } from 'next/server'

function makeNonce() {
  const bytes = new Uint8Array(16)
  crypto.getRandomValues(bytes)
  let binary = ''
  bytes.forEach((b) => {
    binary += String.fromCharCode(b)
  })
  return btoa(binary).replaceAll('+', '-').replaceAll('/', '_').replaceAll('=', '')
}

export async function middleware(request) {
  // Per-request CSP nonce (Next applies it to its inline flight scripts).
  // Scripts are 'self' + nonce only — no 'unsafe-inline' — while styles keep
  // 'unsafe-inline' for React style attributes.
  const nonce = makeNonce()
  const isDev = process.env.NODE_ENV === 'development'
  // Netlify runs this middleware at the edge, but the x-nonce request header
  // never reaches the SSR renderer there — Next then emits inline flight
  // scripts WITHOUT nonces and the browser blocks them all (blank page).
  // On Netlify only, fall back to 'unsafe-inline' for scripts (all other
  // directives stay strict); elsewhere the per-request nonce is kept.
  const hostForEnv = request.headers.get('host') || ''
  const isNetlify =
    !!process.env.NETLIFY ||
    !!process.env.CONTEXT ||
    hostForEnv.endsWith('.netlify.app') ||
    !!request.headers.get('x-nf-request-id')
  const csp = [
    "default-src 'self'",
    "base-uri 'self'",
    "form-action 'self'",
    "frame-ancestors 'self' https://*.e2b.app",
    "object-src 'none'",
    isNetlify
      ? "script-src 'self' 'unsafe-inline'"
      : `script-src 'self' 'nonce-${nonce}'${isDev ? " 'unsafe-eval'" : ''}`,
    "style-src 'self' 'unsafe-inline'",
    "img-src 'self' data: blob: https:",
    "media-src 'self' blob: https:",
    "font-src 'self' data:",
    "worker-src 'self' blob:",
    "connect-src 'self' https://*.supabase.co wss://*.supabase.co"
  ].join('; ')

  const proto = (request.headers.get('x-forwarded-proto') || '').split(',')[0].trim()
  const host = request.headers.get('host') || ''
  const isLocalHost =
    host.startsWith('localhost') || host.startsWith('127.0.0.1') || host.startsWith('[::1]')
  const secureRequest = !isLocalHost
  const isHttps = proto === 'https' || request.nextUrl.protocol === 'https:'

  // Expose the current pathname to Server Components (the tenant layout uses
  // it to render the projector Display route without the app shell/nav).
  const requestHeaders = new Headers(request.headers)
  requestHeaders.set('x-pathname', request.nextUrl.pathname)
  requestHeaders.set('x-nonce', nonce)

  let supabaseResponse = NextResponse.next({ request: { headers: requestHeaders } })

  const supabase = createServerClient(
    process.env.NEXT_PUBLIC_SUPABASE_URL,
    process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY,
    {
      db: { schema: 'projection' },
      cookieOptions: {
        path: '/',
        sameSite: 'lax',
        httpOnly: true,
        secure: secureRequest,
        maxAge: 7 * 24 * 60 * 60
      },
      cookies: {
        getAll() {
          return request.cookies.getAll()
        },
        setAll(cookiesToSet) {
          cookiesToSet.forEach(({ name, value }) =>
            request.cookies.set(name, value)
          )
          supabaseResponse = NextResponse.next({
            request: { headers: requestHeaders }
          })
          supabaseResponse.headers.set('Content-Security-Policy', csp)
          if (secureRequest && isHttps) {
            supabaseResponse.headers.set(
              'Strict-Transport-Security',
              'max-age=31536000; includeSubDomains'
            )
          }
          cookiesToSet.forEach(({ name, value, options }) =>
            supabaseResponse.cookies.set(name, value, options)
          )
        }
      }
    }
  )

  // Refresh the auth session cookie. IMPORTANT: do not run code between
  // createServerClient and getUser.
  await supabase.auth.getUser()

  supabaseResponse.headers.set('Content-Security-Policy', csp)
  if (secureRequest && isHttps) {
    supabaseResponse.headers.set(
      'Strict-Transport-Security',
      'max-age=31536000; includeSubDomains'
    )
  }

  return supabaseResponse
}

export const config = {
  matcher: [
    '/((?!_next/static|_next/image|favicon.ico|.*\\.(?:svg|png|jpg|jpeg|gif|webp|ico)$).*)'
  ]
}
