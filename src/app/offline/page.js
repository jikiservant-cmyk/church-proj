export const dynamic = 'force-dynamic'

export const metadata = {
  title: 'Offline · Church Projection'
}

export default function OfflinePage() {
  return (
    <main className="offline-wrap">
      <section className="offline-card">
        <h1>You’re offline</h1>
        <p>Check your connection, then try again.</p>
        <a className="btn btn-gold" href="/app">Try again</a>
      </section>
    </main>
  )
}
