import type { Metadata } from 'next';
import { LegalPage } from '@/components/legal/LegalPage';
import { DATA_CONTROLLER, PRIVACY_CONTACT_EMAIL, PRIVACY_NOTICE_VERSION } from '@/lib/legal/controller';
import { privacyNotice } from '@/lib/legal/privacy-notice';

/** The text lives in lib/legal/privacy-notice.ts; docs/PRIVACY.md records where each statement is true. */

export const metadata: Metadata = {
  title: 'Privacy Policy | NextBlock',
  description: 'What personal data NextBlock processes, why, who receives it, how long it is kept and what you can ask for.',
};

export default function PrivacyPage() {
  const { intro, sections } = privacyNotice({ controller: DATA_CONTROLLER, contactEmail: PRIVACY_CONTACT_EMAIL });
  return <LegalPage title="Privacy Policy" updated={PRIVACY_NOTICE_VERSION} intro={intro} sections={sections} />;
}
