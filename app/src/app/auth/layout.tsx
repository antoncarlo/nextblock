import Link from 'next/link';

/**
 * Sign-in pages had no way out. A slim bar gives the exits a visitor needs.
 * Author: Anton Carlo Santoro
 */
export default function AuthLayout({ children }: { children: React.ReactNode }) {
  const link = { color: 'var(--accent-navy)' } as const;
  return (
    <>
      <nav
        aria-label="Site"
        // Positioned, so it paints above the page's fixed backdrop instead of under it.
        className="relative z-10 flex flex-wrap items-center justify-between gap-x-5 gap-y-2 px-4 py-4 sm:px-6"
        style={{ fontFamily: "'Inter', sans-serif", fontSize: '14px', borderBottom: '1px solid rgba(0,0,0,0.06)' }}
      >
        <Link href="/" className="hover:underline" style={{ ...link, fontWeight: 600 }}>
          NextBlock home
        </Link>
        <span className="flex flex-wrap gap-x-5 gap-y-2">
          <Link href="/app/start" className="hover:underline" style={link}>
            Steps for each participant
          </Link>
          <Link href="/app" className="hover:underline" style={link}>
            Vault market
          </Link>
        </span>
      </nav>
      {children}
    </>
  );
}
