/**
 * The text of the privacy notice, rendered at /privacy.
 *
 * Every statement describes what the system does today. docs/PRIVACY.md records where
 * each one is true; change the two together with the code they describe, and bump
 * PRIVACY_NOTICE_VERSION. scripts/privacy-notice-smoke.ts checks what can be checked
 * from the repository.
 *
 * Pure (data in, data out) so it runs under `node --experimental-strip-types`.
 */

import type { LegalSection } from '../../components/legal/LegalPage';
import type { DataController } from './controller.ts';

export const DIDIT_LEGAL_LINKS = {
  verificationPrivacyNotice: 'https://didit.me/terms/verification-privacy-notice',
  verificationTerms: 'https://didit.me/terms/identity-verification',
  biometricPolicy: 'https://didit.me/terms/biometric-data-policy',
  subProcessors: 'https://didit.me/terms/sub-processors',
} as const;

export function privacyNotice({
  controller,
  contactEmail,
}: {
  controller: DataController | null;
  contactEmail: string;
}): { intro: string[]; sections: LegalSection[] } {
  const identityDescribed = controller !== null;

  const controllerSection: LegalSection[] = controller
    ? [
        {
          id: 'controller',
          heading: 'Who is responsible',
          body: [
            `${controller.legalName}, ${controller.address}${
              controller.registration ? ` (registration ${controller.registration})` : ''
            }, is the controller of the personal data described here. Write to ${contactEmail} about anything in this notice.`,
          ],
        },
      ]
    : [];

  const identitySection: LegalSection[] = identityDescribed
    ? [
        {
          id: 'identity',
          heading: 'Company identity verification',
          body: [
            'A company that applies for access can be asked to verify itself. Choosing "Verify your company" sends you to a page run by Didit, our identity verification provider. Didit acts as our processor: it handles the data on our instructions.',
            '• Didit reads the company from official company registers, with the names, roles and holdings of its officers and owners as far as the register has them; the applicant can correct or add people. If you are one of them and never used this site, this is where your data comes from.',
            '• Didit checks the company against sanctions, regulatory enforcement and adverse media sources, and each officer and beneficial owner against sanctions, politically exposed persons, criminal and adverse media sources.',
            '• Beneficial owners who hold 25% or more are asked for an identity document and a short selfie check. From these Didit derives biometric data, to check that a real person is present and is the one on the document. The search for the same face in other verifications is switched off. Didit e-mails those people their own verification link.',
            'Legal basis: for company and contact data, the steps you ask for before a business relationship, our legitimate interest in knowing whom we admit, and legal obligations where they apply. For checking officers and owners, our legitimate interest in not dealing with sanctioned or high-risk parties, and legal obligations where they apply. For biometric data, the explicit consent of each person (Article 9(2)(a) GDPR), asked in the verification flow before the face is captured. You can refuse by leaving the flow, and withdraw consent later by writing to us or to Didit; withdrawing does not affect what was done before. Without the check we cannot complete a verification that an approval depends on.',
            'What we keep in our own database: the verification session and its link, its status, and the company name, registration number, country and registry status. We do not copy identity documents, selfies, biometric data or the names of the people verified into it. The full results stay in our Didit account, where our authorised operators can see them.',
            'No application is approved automatically. An approval is a decision of our compliance operator, and when verification is required it also needs a positive result. If you think a result is wrong, write to us and a person will look at it.',
            'Didit stores verification data in the European Union (Ireland). Some of its own providers, for example for e-mail, error monitoring and product analytics, are in the United States; transfers out of the European Economic Area rely on adequacy decisions or standard contractual clauses.',
            'Didit keeps the verification data for the period set in our account, which is no longer than 12 months, and biometric data is deleted together with it. We do not keep face templates after a verification is deleted.',
            'We do not let Didit use our verification data to train its models, and we have not joined its fraud network. For security, fraud prevention and legal compliance Didit can process limited data under its own responsibility, as its notice explains.',
          ],
          links: [
            { label: 'Didit verification privacy notice', href: DIDIT_LEGAL_LINKS.verificationPrivacyNotice },
            { label: 'Didit identity verification terms', href: DIDIT_LEGAL_LINKS.verificationTerms },
            { label: 'Didit biometric data policy', href: DIDIT_LEGAL_LINKS.biometricPolicy },
            { label: 'Didit sub-processors', href: DIDIT_LEGAL_LINKS.subProcessors },
          ],
        },
      ]
    : [];

  return {
    intro: [
      'This notice explains which personal data the NextBlock website and application process, why, who receives it, how long it is kept and what you can ask us to do. It describes the system as it is built today, on the Base Sepolia test network. External counsel has not yet reviewed it.',
    ],
    sections: [
      ...controllerSection,
      {
        id: 'data',
        heading: 'What we process, why, and on what basis',
        body: [
          '• Contact form. The name, company, work e-mail address and message you write on the Contact page, with the topic you choose. The message is sent to our mailbox so that we can reply; the form does not store it in our database. Your IP address is counted for an hour to limit repeated sending. Basis: the steps you ask for, and our legitimate interest in answering.',
          '• Visit data. For the pages you load: your IP address in full, the approximate location derived from it (country, region, city), the referring page, your browser user agent, the page address, the time and a random session identifier. We use it to understand traffic and to fix problems. Basis: our legitimate interest.',
          '• Interaction data. Clicks on buttons and links with their visible label (which can include a shortened wallet address shown on a button), time spent on sections of a page and how far you scroll, with the session identifier and the approximate location. We do not attach your name to it. Basis: our legitimate interest.',
          '• Waitlist. Your name and e-mail address, when you submit the waitlist form. We use them to send you a welcome message and news about NextBlock. Basis: your consent, which you can withdraw at any time by writing to us.',
          '• Applications. Wallet address, company name, legal entity type, jurisdiction, licence number, declared portfolio figure, website, description, and the name and e-mail address of your contact person. For reinsurers, also the onboarding profile: types of policy, geographic scope, premium band and expected capacity. When the application arrives we may send these details to our own inbox. We use them to assess the request for access. Basis: steps you ask for before a business relationship; for the contact person, our legitimate interest in dealing with the company they represent.',
          "• Review and screening records. Who reviewed an application (wallet or e-mail account), each decision and note, and the results of checking the company name against the United States (OFAC) and United Nations sanctions lists, which we download and compare on our own server, and the wallet address against a public sanctions oracle on the Base blockchain. A match can contain the details of a listed person. Approved applications are screened again every month. Basis: our legitimate interest in not dealing with sanctioned parties and in being able to account for decisions, and legal obligations where they apply.",
          '• Accounts. If you sign in by e-mail: your e-mail address and, where assigned, a display name, a role and linked wallet addresses. Basis: providing the access you ask for.',
          '• Documents. Files uploaded for portfolios, bordereaux and claims are kept in private storage, with the file name, size, type, cryptographic fingerprint and the wallet that uploaded them. They can contain personal data about other people: whoever uploads a file must be entitled to share it with us.',
          '• Public record of portfolio documents. For each portfolio document a small record is published on IPFS: fingerprint, file name, type, size, uploading wallet and time. The document itself is not published. A publication on IPFS cannot be reliably removed, so do not put personal data in a file name.',
          '• Notifications. If you turn on e-mail notifications, your e-mail address and that choice, linked to your wallet. Basis: your consent.',
          '• Security. To limit abuse we keep short-lived request counters linked to your IP address or session, and single-use codes for signed requests. Our application logs are designed to hold no names or contact details. Our hosting providers keep their own technical logs, which can include IP addresses. Basis: our legitimate interest in protecting the service.',
        ],
      },
      ...identitySection,
      {
        id: 'cookies',
        heading: 'Cookies and browser storage',
        body: [
          '• nb_sid is our own cookie: a random identifier, not readable by page scripts, that expires 30 minutes after your last page. It groups the pages and interactions of one visit for the statistics described above.',
          '• Your browser local storage keeps small preferences (for example a notice you dismissed, or an onboarding step you can resume) and, if you sign in by e-mail, your sign-in session. Session storage keeps a few choices until you close the tab.',
          '• The wallet connection software and the wallet you choose store what they need in your browser.',
          '• Vercel Web Analytics, from our hosting provider, measures visits without cookies.',
          'We use no advertising cookies and no tracking across other websites.',
        ],
      },
      {
        id: 'recipients',
        heading: 'Who receives data',
        body: [
          'We do not sell personal data. These providers receive what their task needs:',
          '• Supabase: database, file storage, sign-in and the function that sends the waitlist welcome message. Our project is hosted in the European Union (Frankfurt).',
          '• Vercel: website and application hosting, and Web Analytics.',
          '• Resend: delivery of the waitlist welcome message. The welcome message loads its images from an outside host (lovable.app), which sees your IP address if your mail program loads them.',
          '• Google (Gmail, Google Workspace): our mailbox and, where enabled, the delivery of notification e-mails.',
          ...(identityDescribed ? ['• Didit: company identity verification, as described above.'] : []),
          '• Pinata: publication of the portfolio document records on IPFS.',
          '• Wallet and blockchain services: the wallet connection services (including WalletConnect), your wallet provider, the nodes of the Base network and the blockchain data indexer. When your browser queries them they see your IP address and the wallet addresses concerned.',
          'We also disclose data where the law or a lawful order requires it. The platform does not pass applicants’ personal data to reinsurance counterparties.',
        ],
      },
      {
        id: 'transfers',
        heading: 'Transfers outside the European Union',
        body: [
          `Our database is in the European Union. Some of the providers above are based or process data outside the European Economic Area, including in the United States. Write to ${contactEmail} to ask which safeguard applies to a particular transfer.`,
        ],
      },
      {
        id: 'retention',
        heading: 'How long we keep data',
        body: [
          '• Visit and interaction data: deleted after 13 months by an automated daily job.',
          '• Request counters and single-use codes: deleted by the same daily job once they have been expired for a day.',
          '• Waitlist entries: until you ask us to remove them.',
          '• Applications, onboarding profiles, review and screening records, accounts and uploaded documents: for as long as they are needed for your request and the relationship that follows. Nothing deletes them automatically yet. Ask, and we delete what no law or legal claim requires us to keep.',
          '• Blockchain records and IPFS publications: they cannot be deleted.',
        ],
      },
      {
        id: 'on-chain',
        heading: 'Public blockchain data',
        body: [
          'The platform writes wallet addresses, roles and whitelist status, document fingerprints, links to the public document records and protocol accounting to a public blockchain. It is not designed to write names or contact details there. A wallet address can be personal data when it can be linked to you. What is on a public blockchain cannot be changed or erased, so do not use a wallet whose link to your identity would concern you.',
        ],
      },
      {
        id: 'rights',
        heading: 'Your rights',
        body: [
          'You can ask for access to your data, for its correction or deletion, for a restriction of its use, and for a copy you can take elsewhere. You can object to processing based on our legitimate interest, including the visit statistics, and you can withdraw a consent at any time without affecting what was done before.',
          `Write to ${contactEmail}. We may ask you to write from the e-mail address on record, or to sign a message with the wallet concerned, so that nobody else can act on your data. We answer within one month; for a complex request the law allows two more months, and we will tell you if we need them.`,
          'You can also complain to a data protection supervisory authority, in particular where you live or work.',
        ],
      },
      {
        id: 'security',
        heading: 'Security',
        body: [
          'Every database table has row-level security. Application, screening, document and visit data cannot be read or changed directly from a browser: only our server reaches them. A visitor can add a waitlist entry, a signed-in user can read their own account record, and authorised administrators can read the waitlist and manage account roles. The key that gives the server full access is never sent to a browser. Operator actions are bound to signed messages with single-use codes, submissions and reviews are rate limited, and review decisions are recorded in a log that the application does not edit.',
        ],
      },
      {
        id: 'changes',
        heading: 'Changes',
        body: ['A change to this notice appears on this page with a new date before it takes effect.'],
      },
    ],
  };
}
