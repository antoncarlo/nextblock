import { getEmailProvider, type EmailSendResult } from '@/lib/email/provider';
import { renderKycExpiryDigestEmail } from '@/lib/email/templates';
import { kycExpirySummary, type KycExpiryAlert } from '@/lib/admin/user-registry';

/**
 * SERVER-ONLY. Sends the verification expiry digest to the KYB reviewer address
 * (KYB_NOTIFY_EMAIL), through the same e-mail provider as the application alerts.
 *
 * Ready but deliberately NOT scheduled: no route, cron or job calls it. The console and
 * the notification bell show the same list; wiring this to a schedule is a separate
 * decision. It sends nothing when there is no alert or no recipient is configured.
 */
export async function sendKycExpiryDigestToOperators(
  alerts: readonly KycExpiryAlert[],
  labelOf: (wallet: string) => string = () => '',
  env: Record<string, string | undefined> = process.env,
): Promise<EmailSendResult | { ok: false; provider: 'none'; reason: string }> {
  const to = env.KYB_NOTIFY_EMAIL;
  if (!to) return { ok: false, provider: 'none', reason: 'KYB_NOTIFY_EMAIL is not set' };
  if (alerts.length === 0) return { ok: false, provider: 'none', reason: 'nothing to report' };

  const email = renderKycExpiryDigestEmail({
    summary: kycExpirySummary(alerts),
    rows: alerts.map((a) => ({
      wallet: a.wallet,
      name: labelOf(a.wallet),
      expiryIso: new Date(a.expiry * 1000).toISOString(),
      state: a.state,
      days: a.days,
    })),
    appUrl: env.NEXT_PUBLIC_APP_URL ?? 'https://nextblock.finance',
  });
  return getEmailProvider(env).send({ to, subject: email.subject, text: email.text, html: email.html });
}
