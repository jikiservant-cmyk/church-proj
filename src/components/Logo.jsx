import Link from 'next/link'

export default function Logo({ href = '/', label = 'Church Projection' }) {
  return (
    <Link href={href} className="logo" aria-label={label}>
      <span className="logo-mark" aria-hidden="true">
        <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round">
          <path d="M12 3v18" />
          <path d="M6 8h12" />
        </svg>
      </span>
      <span>{label}</span>
    </Link>
  )
}
