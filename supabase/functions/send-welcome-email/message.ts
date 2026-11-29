/**
 * The waitlist welcome message and the rules for what may go into it. Pure.
 */

export const CONTACT_ADDRESS = 'info@nextblock.finance';

/** One plain address: no lists, display names, line breaks or markup. */
const EMAIL = /^[^\s@,;:<>()[\]\\"]+@[^\s@,;:<>()[\]\\"'/]+\.[^\s@,;:<>()[\]\\"'/]+$/;
/** One word made of letters, with apostrophes or hyphens inside: it cannot be a link or markup. */
const FIRST_NAME = /^\p{L}[\p{L}\p{M}'’-]{0,39}$/u;

export function singleAddress(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const address = value.trim();
  return address.length <= 255 && EMAIL.test(address) ? address : null;
}

export function safeFirstName(fullName: unknown): string | null {
  if (typeof fullName !== 'string') return null;
  const word = fullName.normalize('NFC').trim().split(/\s+/)[0] ?? '';
  return FIRST_NAME.test(word) ? word : null;
}

const escapeHtml = (text: string) =>
  text.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c] ?? c);

/** The name is greeted with an apostrophe or hyphen as typed; anything else was already refused. */
const greeting = (firstName: string | null) =>
  firstName ? `Hi ${escapeHtml(firstName).replace(/&#39;/g, '’')},` : 'Hello,';

export function welcomeEmail(firstName: string | null): { subject: string; html: string } {
  return {
    subject: 'Thank you for your interest in NextBlock',
    html: `
          <div style="font-family: 'Helvetica Neue', Arial, sans-serif; max-width: 600px; margin: 0 auto; color: #1A1F2E; background-color: #ffffff;">
            <!-- Logo -->
            <div style="text-align: center; padding: 40px 20px 24px;">
              <img src="https://landing-whisper-wave.lovable.app/images/email-logo.png" alt="NextBlock" style="height: 200px; width: auto;" />
            </div>

            <!-- Body -->
            <div style="padding: 0 32px 32px;">
              <p style="font-size: 16px; line-height: 1.6;">${greeting(firstName)}</p>
              <p style="font-size: 16px; line-height: 1.6;">
                Thank you for reaching out.
              </p>
              <p style="font-size: 16px; line-height: 1.6;">
                We're building institutional infrastructure for the largest untokenized real-world asset class — insurance. You'll receive updates on protocol development, milestones, and early access opportunities as we approach launch.
              </p>
              <p style="font-size: 16px; line-height: 1.6;">
                If you'd like to explore a partnership, integration, or institutional collaboration, feel free to contact us directly at <a href="mailto:${CONTACT_ADDRESS}" style="color: #1B3A6B;">${CONTACT_ADDRESS}</a>.
              </p>
              <p style="font-size: 16px; line-height: 1.6;">
                More soon.
              </p>
              <p style="font-size: 16px; line-height: 1.6; margin-top: 32px;">
                <strong>NextBlock Team</strong><br/>
                <a href="https://nextblock.finance" style="color: #1B3A6B;">nextblock.finance</a>
              </p>
            </div>

            <!-- Footer Image -->
            <div style="width: 100%;">
              <img src="https://landing-whisper-wave.lovable.app/images/email-footer.png" alt="" style="width: 100%; height: auto; display: block;" />
            </div>

            <!-- Social Links -->
            <div style="background-color: #f8f8f8; padding: 24px 32px; text-align: center;">
              <div style="margin-bottom: 16px;">
                <a href="https://x.com/NBlock2040" style="color: #1B3A6B; text-decoration: none; margin: 0 12px; font-size: 14px;">X (Twitter)</a>
                <a href="https://www.linkedin.com/company/next-block" style="color: #1B3A6B; text-decoration: none; margin: 0 12px; font-size: 14px;">LinkedIn</a>
                <a href="mailto:${CONTACT_ADDRESS}" style="color: #1B3A6B; text-decoration: none; margin: 0 12px; font-size: 14px;">Email</a>
                <a href="https://github.com/alessandromaci/nextblock" style="color: #1B3A6B; text-decoration: none; margin: 0 12px; font-size: 14px;">GitHub</a>
              </div>
              <p style="font-size: 12px; color: #8A8A8A; margin: 0;">
                NextBlock &mdash; The Universal Marketplace for Insurance-Linked Assets<br/>
                <a href="https://nextblock.finance" style="color: #1B3A6B;">nextblock.finance</a>
              </p>
            </div>
          </div>
        `,
  };
}
