'use client';

/** The strategies catalogue before the first strategy exists: said plainly, nothing invented. */
export function StrategiesEmpty() {
  return (
    <section data-track-section="market_strategies" className="glass-tile p-6">
      <p className="section-label" style={{ marginBottom: 4 }}>Strategies · curated by syndicates</p>
      <h2 className="text-[22px] text-gray-900" style={{ fontFamily: "var(--font-playfair), 'Playfair Display', Georgia, serif", fontWeight: 400 }}>
        The first strategies are being prepared
      </h2>
      <p className="mt-2 max-w-2xl text-sm leading-relaxed text-gray-600">
        A strategy will spread your deposit across several vaults under a mandate a syndicate publishes and cannot
        change afterwards, so you choose the manager instead of each vault. None is live yet: this list fills from the
        chain when the first one is published.
      </p>
    </section>
  );
}
