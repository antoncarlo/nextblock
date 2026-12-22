import type { Metadata } from 'next';
import { LegalPage } from '@/components/legal/LegalPage';
import { pageMetadata } from '@/lib/site/page-metadata';
import { DATA_CONTROLLER, PRIVACY_CONTACT_EMAIL, PRIVACY_NOTICE_VERSION } from '@/lib/legal/controller';
import { privacyNotice } from '@/lib/legal/privacy-notice';

/** The text lives in lib/legal/privacy-notice.ts; docs/PRIVACY.md records where each statement is true. */

const TITLE = 'Privacy Policy: How NextBlock Handles Data';
const DESCRIPTION =
  'Which personal data the NextBlock website and app process, why, who receives it, how long it is kept, and how to ask for access, correction or deletion.';

export const metadata: Metadata = pageMetadata('/privacy', TITLE, DESCRIPTION);

export default function PrivacyPage() {
  const { intro, sections } = privacyNotice({ controller: DATA_CONTROLLER, contactEmail: PRIVACY_CONTACT_EMAIL });
  return <LegalPage path="/privacy" title="Privacy policy" description={DESCRIPTION} updated={PRIVACY_NOTICE_VERSION} intro={intro} sections={sections} />;
}
