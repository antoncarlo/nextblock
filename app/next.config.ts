import type { NextConfig } from "next";

// Content-Security-Policy notes:
// - connect-src additionally allows *.walletconnect.org (relay/pulse moved to
//   the .org domains in WalletConnect v2 infrastructure); without it the
//   wallet modal cannot open sessions in production.
// - connect-src allows api.web3modal.org: RainbowKit v2 fetches the AppKit
//   config from there before the wallet modal can render its wallet list. It was
//   blocked, which is the same failure mode as the .org relay domains above and
//   shows up as a modal that opens empty or not at all.
// - connect-src allows api.goldsky.com: every indexed read (LP exit history,
//   epoch settlements, NAV series) goes to the subgraph from the browser. It
//   was missing, so those queries were blocked by the policy and surfaced as
//   "Failed to fetch" — the endpoint was healthy the whole time and answered
//   curl normally. If the subgraph ever moves off Goldsky, this line moves too,
//   or the same silent failure returns.
// - Legacy demo chains (Ethereum Sepolia, Arc) use RPC endpoints that are NOT
//   allow-listed on purpose: their reads fail closed and the UI already
//   renders them as unavailable/demo-legacy.
// - The typefaces (IBM Plex Sans, Playfair Display) are served from our own address by
//   next/font, so no font host is allow-listed.
// - frame-src allows verify.walletconnect.org and .com: WalletConnect's Verify API
//   loads a hidden frame from there so a wallet can tell the user which site is
//   asking to connect. With no frame-src the frame fell under default-src 'self'
//   and was blocked, so wallets could not confirm the domain. Nothing else is framed.
// - frame-ancestors 'none' + X-Frame-Options DENY: the app is never embedded.
const connectSources = [
  "'self'",
  "https://*.supabase.co",
  "wss://*.supabase.co",
  "https://*.walletconnect.com",
  "wss://*.walletconnect.com",
  "https://*.walletconnect.org",
  "wss://*.walletconnect.org",
  "https://api.web3modal.org",
  "https://*.alchemy.com",
  "https://mainnet.base.org",
  "https://sepolia.base.org",
  "https://api.goldsky.com",
];

const contentSecurityPolicy = [
  "default-src 'self'",
  "script-src 'self' 'unsafe-eval' 'unsafe-inline'",
  "style-src 'self' 'unsafe-inline'",
  "font-src 'self' data:",
  "img-src 'self' data: https:",
  `connect-src ${connectSources.join(" ")}`,
  "frame-src 'self' https://verify.walletconnect.org https://verify.walletconnect.com",
  "frame-ancestors 'none'",
].join("; ");

const securityHeaders = [
  { key: "Content-Security-Policy", value: contentSecurityPolicy },
  { key: "X-Frame-Options", value: "DENY" },
  { key: "X-Content-Type-Options", value: "nosniff" },
  { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
  { key: "Permissions-Policy", value: "camera=(), microphone=(), geolocation=()" },
  {
    key: "Strict-Transport-Security",
    value: "max-age=63072000; includeSubDomains; preload",
  },
];

const nextConfig: NextConfig = {
  reactStrictMode: true,
  // The site's icons come from Icons8: this server fetches and caches them and serves them
  // from our own address, so visitors do not contact Icons8 (src/lib/icons/icons8.ts).
  images: {
    remotePatterns: [{ protocol: "https", hostname: "img.icons8.com", pathname: "/" }],
  },
  // Addresses that moved when the documentation became the Learn pages. One hop each, permanent (308).
  // The old /docs#/group/page anchors never reach the server: /learn sends those visitors on.
  async redirects() {
    return [
      { source: '/app/borrow', destination: '/app/lend', permanent: true },
      { source: '/docs', destination: '/learn', permanent: true },
      { source: '/learn/introduction/status', destination: '/status', permanent: true },
      { source: '/learn/introduction/gettingstarted', destination: '/learn', permanent: true },
      { source: '/learn/legal/terms', destination: '/terms', permanent: true },
      { source: '/learn/legal/privacy', destination: '/privacy', permanent: true },
    ];
  },
  // The server reads the published strategy sheets to state their expected return.
  outputFileTracingIncludes: {
    '/app': ['./public/strategy-sheets/*.json'],
    '/api/market': ['./public/strategy-sheets/*.json'],
  },
  async headers() {
    return [
      {
        source: "/(.*)",
        headers: securityHeaders,
      },
    ];
  },
  experimental: {
    // Incremental Turbopack filesystem cache for production builds.
    turbopackFileSystemCacheForBuild: true,
    // CI_FAST_BUILD=1 skips minification ONLY in time-boxed CI/sandbox
    // verification builds (compile-correctness check). Local/production
    // builds keep full minification (default).
    ...(process.env.CI_FAST_BUILD === "1" ? { turbopackMinify: false, turbopackSourceMaps: false } : {}),
  },
};

export default nextConfig;
