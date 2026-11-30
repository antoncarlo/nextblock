'use client';

/**
 * Explicit data-source labelling (Phase 9 requirement): every figure shown in
 * the institutional dashboards must declare where it comes from. Nothing may be
 * presented as something it is not: a figure is on-chain state, an off-chain
 * provider's attestation, a backend record, or unavailable.
 */
export type DataSource = 'onchain' | 'attested' | 'backend' | 'unavailable';

const CONFIG: Record<DataSource, { label: string; bg: string; color: string; border: string }> = {
  'onchain':      { label: 'On-chain',      bg: 'rgba(22,101,52,0.08)',  color: '#166534', border: 'rgba(22,101,52,0.25)' },
  // A figure computed off-chain by a provider and attested on-chain by a publisher
  // holding ORACLE_ROLE, with the hash of the provider's report anchored beside it
  // (NAV, risk score, claim assessment). Advisory: it is not vault accounting.
  'attested':     { label: 'Oracle-attested', bg: 'rgba(91,33,182,0.08)', color: '#5B21B6', border: 'rgba(91,33,182,0.25)' },
  // Real instructional/off-chain records (e.g. KYB pipeline): not on-chain
  // state either.
  'backend':      { label: 'Backend',       bg: 'rgba(13,116,144,0.08)', color: '#0E7490', border: 'rgba(13,116,144,0.25)' },
  'unavailable':  { label: 'Unavailable',   bg: 'rgba(127,29,29,0.08)',  color: '#7F1D1D', border: 'rgba(127,29,29,0.25)' },
};

/** Text colours that stay readable over the dark banners. */
const ON_DARK: Record<DataSource, string> = {
  'onchain': '#9BF0BC',
  'attested': '#D9C6FF',
  'backend': '#A5EAF7',
  'unavailable': '#FFC4C4',
};

export function DataSourceBadge({
  source,
  title,
  onDark = false,
}: {
  source: DataSource;
  title?: string;
  onDark?: boolean;
}) {
  const cfg = CONFIG[source];
  return (
    <span
      title={title ?? `Data source: ${cfg.label}`}
      style={{
        display: 'inline-flex',
        alignItems: 'center',
        gap: 4,
        fontSize: 10,
        fontWeight: 600,
        letterSpacing: '0.06em',
        textTransform: 'uppercase',
        padding: '2px 8px',
        borderRadius: 9999,
        background: onDark ? 'rgba(255,255,255,0.12)' : cfg.bg,
        color: onDark ? ON_DARK[source] : cfg.color,
        border: `1px solid ${onDark ? 'rgba(255,255,255,0.3)' : cfg.border}`,
        whiteSpace: 'nowrap',
      }}
    >
      {cfg.label}
    </span>
  );
}

/** Full-width banner for sections whose backing contract is not deployed. */
export function UnavailableNotice({ what }: { what: string }) {
  return (
    <div className="glass-note glass-note-error" style={{ padding: '12px 18px', fontSize: 13 }}>
      <strong>Unavailable.</strong> {what} is not deployed on this network. No
      substitute data is shown by design — connect to a network where the
      institutional protocol stack is deployed.
    </div>
  );
}
