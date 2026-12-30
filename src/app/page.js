import { redirect } from 'next/navigation'

// The app starts on the login page — there is no public landing page.
// Signed-in visitors are bounced by /login straight through to /app.
export const dynamic = 'force-dynamic'

export default function HomePage() {
  redirect('/login')
}
