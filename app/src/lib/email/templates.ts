/**
 * Email templates for notification kinds (Batch C).
 *
 * Pure: no provider, no React. Each builder takes the structured event and
 * returns subject + text + html. HTML is intentionally minimal — institutional
 * recipients open these in conservative clients; we lead with the plain text.
 */

import type { NotificationKind } from '@/lib/notifications/derive';

export interface RenderedEmail {
  subject: string;
  text: string;
  html: string;
}

export interface NotificationEmailInput {
  claimId: number;
  kind: NotificationKind;
  message: string;
  vault: string;
  appUrl: string;
}

const FOOTER_TEXT = '\n\n—\nNextBlock notifications.\nManage your preferences: ';
const FOOTER_HTML = `
  <hr style="border:none;border-top:1px solid #e5e7eb;margin:24px 0;" />
  <p style="font-size:12px;color:#6b7280;">
    NextBlock notifications. <a href="{{prefsUrl}}" style="color:#5b21b6;">Manage your preferences</a>.
  </p>
`;

function safeUrl(appUrl: string, path: string): string {
  // Trim trailing slash, append path verbatim. No interpolation of recipient
  // data into the URL — the claim id is numeric on-chain so it's safe.
  const base = appUrl.replace(/\/+$/, '');
  return `${base}${path}`;
}

export function renderNotificationEmail(input: NotificationEmailInput): RenderedEmail {
  const claimsUrl = safeUrl(input.appUrl, '/app/claims');
  const prefsUrl = safeUrl(input.appUrl, '/app/me');

  const subject =
    input.kind === 'status_change'
      ? `NextBlock: Claim #${input.claimId} update`
      : input.kind === 'evidence_uploaded'
        ? `NextBlock: New evidence on claim #${input.claimId}`
        : `NextBlock: Claim #${input.claimId}`;

  const text =
    `${input.message}\n\n` +
    `Vault: ${input.vault}\n` +
    `Review on the Claims Control Room: ${claimsUrl}` +
    FOOTER_TEXT +
    prefsUrl;

  const html =
    `<div style="font-family:-apple-system,Segoe UI,Roboto,sans-serif;color:#111827;max-width:560px;">` +
    `<p style="font-size:14px;line-height:1.5;">${escapeHtml(input.message)}</p>` +
    `<p style="font-size:12px;color:#6b7280;">Vault: <code style="font-family:Menlo,monospace;">${escapeHtml(input.vault)}</code></p>` +
    `<p style="font-size:14px;"><a href="${escapeAttr(claimsUrl)}" style="color:#5b21b6;font-weight:500;">Open Claims Control Room →</a></p>` +
    FOOTER_HTML.replaceAll('{{prefsUrl}}', escapeAttr(prefsUrl)) +
    `</div>`;

  return { subject, text, html };
}

export interface KybApplicationEmailInput {
  /** Human-readable role, e.g. "Institutional Liquidity Provider". */
  applicantTypeLabel: string;
  companyName: string;
  jurisdiction: string;
  contactName: string;
  contactEmail: string;
  declaredPortfolio: string | null;
  appUrl: string;
}

/**
 * Admin alert: a new onboarding application landed and is awaiting review.
 * Unlike the user-facing notification email this has no preferences footer —
 * it goes to the KYB reviewer, not the applicant. Kept PII-light and factual
 * so the reviewer can triage "who is asking for what" straight from the inbox.
 */
export function renderKybApplicationEmail(input: KybApplicationEmailInput): RenderedEmail {
  const reviewUrl = safeUrl(input.appUrl, '/app/admin');
  const subject = `NextBlock: New ${input.applicantTypeLabel} application — ${input.companyName}`;
  const figureLine = input.declaredPortfolio ? `\nDeclared figure: ${input.declaredPortfolio}` : '';

  const text =
    `A new onboarding application is awaiting review.\n\n` +
    `Role: ${input.applicantTypeLabel}\n` +
    `Entity: ${input.companyName}\n` +
    `Jurisdiction: ${input.jurisdiction}\n` +
    `Contact: ${input.contactName} (${input.contactEmail})` +
    figureLine +
    `\n\nOpen the full application and approve it in the Admin panel:\n${reviewUrl}`;

  const figureHtml = input.declaredPortfolio
    ? `<p style="font-size:12px;color:#6b7280;margin:2px 0;">Declared figure: ${escapeHtml(input.declaredPortfolio)}</p>`
    : '';

  const html =
    `<div style="font-family:-apple-system,Segoe UI,Roboto,sans-serif;color:#111827;max-width:560px;">` +
    `<p style="font-size:14px;line-height:1.5;">A new onboarding application is awaiting review.</p>` +
    `<p style="font-size:14px;margin:2px 0;"><strong>${escapeHtml(input.applicantTypeLabel)}</strong> — ${escapeHtml(input.companyName)}</p>` +
    `<p style="font-size:12px;color:#6b7280;margin:2px 0;">Jurisdiction: ${escapeHtml(input.jurisdiction)}</p>` +
    `<p style="font-size:12px;color:#6b7280;margin:2px 0;">Contact: ${escapeHtml(input.contactName)} (${escapeHtml(input.contactEmail)})</p>` +
    figureHtml +
    `<p style="font-size:14px;margin-top:16px;"><a href="${escapeAttr(reviewUrl)}" style="color:#166534;font-weight:500;">Review &amp; approve in the Admin panel →</a></p>` +
    `</div>`;

  return { subject, text, html };
}

export interface KycExpiryDigestInput {
  /** The summary line, e.g. from kycExpirySummary. */
  summary: string;
  rows: Array<{ wallet: string; name: string; expiryIso: string; state: 'expired' | 'expiring'; days: number }>;
  appUrl: string;
}

/**
 * Operator digest: whitelisted wallets whose KYC date on the ComplianceRegistry has passed
 * or falls within the alert window. Goes to the KYB reviewer address, not to the investors.
 */
export function renderKycExpiryDigestEmail(input: KycExpiryDigestInput): RenderedEmail {
  const consoleUrl = safeUrl(input.appUrl, '/app/admin/users#kyc-expiry');
  const subject = `NextBlock: verification expiry, ${input.rows.length} wallet${input.rows.length === 1 ? '' : 's'} to review`;
  const line = (r: KycExpiryDigestInput['rows'][number]) =>
    `${r.wallet}${r.name ? ` (${r.name})` : ''}: ${r.expiryIso.slice(0, 10)}, ${
      r.state === 'expired' ? `expired ${Math.abs(r.days)} days ago` : `expires in ${r.days} days`
    }`;

  const text =
    `${input.summary}\n\n` + input.rows.map(line).join('\n') + `\n\nReview and renew in the users console:\n${consoleUrl}`;

  const html =
    `<div style="font-family:-apple-system,Segoe UI,Roboto,sans-serif;color:#111827;max-width:560px;">` +
    `<p style="font-size:14px;line-height:1.5;">${escapeHtml(input.summary)}</p>` +
    `<ul style="font-size:12px;color:#374151;padding-left:18px;">` +
    input.rows.map((r) => `<li style="margin:2px 0;">${escapeHtml(line(r))}</li>`).join('') +
    `</ul>` +
    `<p style="font-size:14px;margin-top:16px;"><a href="${escapeAttr(consoleUrl)}" style="color:#1B3A6B;font-weight:500;">Open the users console</a></p>` +
    `</div>`;

  return { subject, text, html };
}

function escapeHtml(s: string): string {
  return s
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');
}
function escapeAttr(s: string): string {
  // URL-safe enough for href/src; the inputs are already controlled (appUrl
  // env + numeric claim id), but defensive anyway.
  return s.replaceAll('"', '&quot;').replaceAll('<', '&lt;');
}
