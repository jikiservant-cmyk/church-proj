import './globals.css'
import PwaRegister from '@/components/PwaRegister'
import InstallPrompt from '@/components/InstallPrompt'

export const metadata = {
  title: 'Church Projection — Luganda scripture & worship lyrics, multi-tenant',
  description:
    'Multi-tenant church projection platform: live Luganda transcription by Sunbird AI, automatic scripture matching, and worship lyrics for every church.',
  applicationName: 'Church Projection',
  manifest: '/manifest.webmanifest',
  icons: {
    icon: '/icons/icon-192.png',
    apple: '/icons/apple-touch-icon.png'
  },
  appleWebApp: {
    capable: true,
    title: 'Church Projection',
    statusBarStyle: 'black-translucent'
  }
}

export const viewport = {
  themeColor: '#17100a',
  width: 'device-width',
  initialScale: 1,
  viewportFit: 'cover'
}

export default function RootLayout({ children }) {
  return (
    <html lang="en">
      <body>
        {children}
        <PwaRegister />
        <InstallPrompt />
      </body>
    </html>
  )
}
