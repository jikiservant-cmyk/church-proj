/** @type {import('next').NextConfig} */

// Static security headers for every route. Content-Security-Policy is set
// per-request with a nonce in src/middleware.js (Next applies the nonce to
// its inline flight scripts), so it intentionally does not live here.
const securityHeaders = [
  { key: 'X-Content-Type-Options', value: 'nosniff' },
  { key: 'Referrer-Policy', value: 'strict-origin-when-cross-origin' },
  {
    key: 'Permissions-Policy',
    value: 'camera=(), microphone=(self), geolocation=(), payment=(), usb=()'
  }
]

const nextConfig = {
  reactStrictMode: true,
  poweredByHeader: false,
  // Dev-only: allow the Arena sandbox preview origin to load HMR assets.
  allowedDevOrigins: ['*.e2b.app'],
  async headers() {
    return [
      {
        source: '/:path*',
        headers: securityHeaders
      },
      {
        source: '/sw.js',
        headers: [
          { key: 'Cache-Control', value: 'no-cache, no-store, must-revalidate' },
          { key: 'Service-Worker-Allowed', value: '/' }
        ]
      },
      {
        source: '/manifest.webmanifest',
        headers: [
          { key: 'Content-Type', value: 'application/manifest+json' },
          { key: 'Cache-Control', value: 'public, max-age=86400' }
        ]
      }
    ]
  }
}

export default nextConfig
