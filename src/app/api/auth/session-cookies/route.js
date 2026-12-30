import { NextResponse } from 'next/server'
import { cookies } from 'next/headers'

export const runtime = 'nodejs'

// Same-origin bridge for the Supabase browser client's cookie storage.
// @supabase/ssr's browser client normally writes the session cookie via
// document.cookie, which can never be httpOnly. Instead the browser client
// (see src/lib/supabase/client.js) sends its cookie reads/writes here, and
// this route reads/sets the real cookies server-side with httpOnly=true.
// Only Supabase auth-token cookies are touched, and cross-origin callers
// are rejected.
const AUTH_COOKIE_RE = /^sb-[a-z0-9]+-auth-token(?:-code-verifier)?(?:\.\d+)?$/i
const SESSION_MAX_AGE = 7 * 24 * 60 * 60

function sameOrigin(request) {
  const origin = request.headers.get('origin')
  if (!origin) return true
  try {
    return new URL(origin).host === request.headers.get('host')
  } catch {
    return false
  }
}

function cookieSecure(request) {
  const host = request.headers.get('host') || ''
  const isLocalHost =
    host.startsWith('localhost') || host.startsWith('127.0.0.1') || host.startsWith('[::1]')
  return !isLocalHost
}

export async function GET(request) {
  if (!sameOrigin(request)) {
    return NextResponse.json({ error: 'Forbidden.' }, { status: 403 })
  }
  const store = await cookies()
  const list = store
    .getAll()
    .filter((c) => AUTH_COOKIE_RE.test(c.name))
    .map((c) => ({ name: c.name, value: c.value }))
  return NextResponse.json({ cookies: list })
}

export async function POST(request) {
  if (!sameOrigin(request)) {
    return NextResponse.json({ error: 'Forbidden.' }, { status: 403 })
  }
  let body
  try {
    body = await request.json()
  } catch {
    return NextResponse.json({ error: 'Invalid JSON body.' }, { status: 400 })
  }
  const incoming = Array.isArray(body?.cookies) ? body.cookies.slice(0, 20) : []
  const store = await cookies()
  const secure = cookieSecure(request)
  for (const { name, value, options } of incoming) {
    if (typeof name !== 'string' || !AUTH_COOKIE_RE.test(name)) continue
    if (value) {
      store.set(name, String(value), {
        httpOnly: true,
        path: '/',
        sameSite: 'lax',
        secure,
        maxAge: Number(options?.maxAge) > 0 ? Number(options.maxAge) : SESSION_MAX_AGE
      })
    } else {
      store.delete(name)
    }
  }
  return NextResponse.json({ ok: true })
}
