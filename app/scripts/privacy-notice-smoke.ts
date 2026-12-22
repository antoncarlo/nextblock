/**
 * Smoke: the privacy notice and the promises it makes about the system.
 * Runs under `node --experimental-strip-types` — pure, reads repository files only.
 *
 * A notice drifts when the system changes and nobody rereads it. The checks below tie
 * the statements that can be checked from the repository to the code that makes them true.
 */
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { DATA_CONTROLLER, PRIVACY_CONTACT_EMAIL, PRIVACY_NOTICE_VERSION } from '../src/lib/legal/controller.ts';
import { DIDIT_LEGAL_LINKS, privacyNotice } from '../src/lib/legal/privacy-notice.ts';

let failures = 0;
function check(name: string, cond: boolean): void {
  console.log(`${cond ? 'PASS' : 'FAIL'} ${name}`);
  if (!cond) failures++;
}

const repoFile = (path: string) => readFileSync(fileURLToPath(new URL(`../../${path}`, import.meta.url)), 'utf8');

type Notice = ReturnType<typeof privacyNotice>;
const textOf = (notice: Notice) =>
  [...notice.intro, ...notice.sections.flatMap((s) => [s.heading ?? '', ...s.body])].join('\n');
const linksOf = (notice: Notice) => notice.sections.flatMap((s) => s.links ?? []).map((l) => l.href);
const section = (notice: Notice, id: string) => notice.sections.find((s) => s.id === id);

// Test fixture only: never rendered.
const FIXTURE = { legalName: 'Fixture Controller Ltd', address: '1 Fixture Street, Fixtureland', registration: 'FX-000' };

const without = privacyNotice({ controller: null, contactEmail: PRIVACY_CONTACT_EMAIL });
const withController = privacyNotice({ controller: FIXTURE, contactEmail: PRIVACY_CONTACT_EMAIL });

// --- what is always described ---
for (const [label, needle] of [
  ['full IP address', 'IP address in full'],
  ['clicked labels', 'visible label'],
  ['waitlist', 'waitlist'],
  ['welcome e-mail provider', 'Resend'],
  ['database provider and region', 'Frankfurt'],
  ['hosting provider', 'Vercel'],
  ['public IPFS manifest', 'IPFS'],
  ['sanctions screening', 'OFAC'],
  ['the session cookie', 'nb_sid'],
  ['browser storage', 'local storage'],
  ['analytics retention', '13 months'],
  ['complaint right', 'supervisory authority'],
  ['withdrawal of consent', 'withdraw'],
] as const) {
  check(`describes ${label}`, textOf(without).includes(needle));
}
check('names the contact address', textOf(without).includes(PRIVACY_CONTACT_EMAIL));
check('keeps the #cookies anchor the footer links to', section(without, 'cookies') !== undefined);

// --- the controller, and identity verification, which depends on it ---
check('no controller -> no controller section', section(without, 'controller') === undefined);
check('no controller -> identity verification is not described', section(without, 'identity') === undefined);
check('no controller -> Didit is not named', !textOf(without).includes('Didit'));
check(
  'controller -> name, address and registration are shown',
  [FIXTURE.legalName, FIXTURE.address, FIXTURE.registration].every((v) => textOf(withController).includes(v)),
);
check('controller -> identity verification is described', section(withController, 'identity') !== undefined);
check(
  "identity section links Didit's privacy notice, terms, biometric policy and sub-processors",
  Object.values(DIDIT_LEGAL_LINKS).every((href) => linksOf(withController).includes(href)),
);
for (const [label, needle] of [
  ['biometric data', 'biometric'],
  ['explicit consent', 'explicit consent'],
  ["the provider's role", 'processor'],
  ['where the provider stores data', 'Ireland'],
  ['the provider retention ceiling', '12 months'],
  ['that approval is not automatic', 'No application is approved automatically'],
  // What the configured verification actually does with the people behind a company.
  ['that officers and owners are read from company registers', 'official company registers'],
  ['screening of officers and owners', 'politically exposed persons'],
  ['criminal and adverse media sources', 'criminal and adverse media'],
  ['who is asked for a document and a face check', '25%'],
  ['that faces are not searched across verifications', 'search for the same face in other verifications is switched off'],
] as const) {
  check(`identity section describes ${label}`, (section(withController, 'identity')?.body.join('\n') ?? '').includes(needle));
}

// --- nothing unfinished is published ---
for (const [label, notice] of [['without', without], ['with', withController]] as const) {
  check(`no placeholder text (${label} controller)`, !/<[A-Z][^>]*>|\bTBD\b|\bTODO\b|\bundefined\b|\bnull\b|\[[A-Z ]+\]/.test(textOf(notice)));
  check(`no empty paragraph (${label} controller)`, notice.sections.every((s) => s.body.length > 0 && s.body.every((p) => p.trim().length > 2)));
}
check(
  'the stated controller is complete or absent',
  DATA_CONTROLLER === null ||
    [DATA_CONTROLLER.legalName, DATA_CONTROLLER.address].every((v) => v.trim().length > 3 && !/[<>[\]]|TBD|TODO/.test(v)),
);
check('the notice version is a date', /^\d{4}-\d{2}-\d{2}$/.test(PRIVACY_NOTICE_VERSION));

// --- the retention promise has a job behind it ---
const jobs = repoFile('.github/workflows/scheduled-jobs.yml');
const retentionJob = jobs.split(/\n  (?=[a-z][a-z-]*:\n)/).find((block) => block.includes('/api/admin/retention')) ?? '';
const retentionCron = /github\.event\.schedule == '([^']+)'/.exec(retentionJob)?.[1] ?? '';
check('the retention purge is scheduled daily', /^\d+ \d+ \* \* \*$/.test(retentionCron));
check('and that schedule is declared', jobs.includes(`cron: '${retentionCron}'`));
check('the purge does not wait for another job', !retentionJob.includes('/api/sanctions/rescreen'));
const retentionRoute = repoFile('app/src/app/api/admin/retention/route.ts');
check('analytics rows live 13 months', /ANALYTICS_RETENTION_DAYS = 396\b/.test(retentionRoute));
check('temporary rows live one day', /EPHEMERAL_RETENTION_HOURS = 24\b/.test(retentionRoute));

// --- the repository is public: no workflow may put rows into an artifact ---
const backup = repoFile('.github/workflows/monthly-backup.yml');
const dumpCommands = backup
  .replace(/\\\n\s*/g, ' ')
  .split('\n')
  .filter((line) => /^\s*pg_dump\s/.test(line));
check('the backup workflow dumps structure only', dumpCommands.every((line) => line.includes('--schema-only')));
check('and does not dump rows by another route', !/\b(pg_dumpall|COPY\s|--data-only|--inserts)\b/.test(backup));

// --- the places that ask for personal data link to the notice ---
const applyPage = repoFile('app/src/app/app/apply/page.tsx');
check('the application forms link the notice', (applyPage.match(/href="\/privacy"/g) ?? []).length >= 1);
check('no legal link in the application forms points to the home page', !/<Link href="\/"[^>]*>\s*(Privacy|Terms)/.test(applyPage));
check('the contact form links the notice', repoFile('app/src/components/site/ContactForm.tsx').includes('href="/privacy"'));
check('and the notice describes the contact form', textOf(without).includes('Contact form'));
check('no typeface is loaded from an outside host', !/fonts\.(googleapis|gstatic)\.com/.test(repoFile('app/src/app/globals.css') + repoFile('app/next.config.ts')));
const identityAction = repoFile('app/src/components/kyb/IdentityVerificationAction.tsx');
const beforeSubmit = repoFile('app/src/components/kyb/VerificationBeforeSubmit.tsx');
const noticeBox = repoFile('app/src/components/kyb/IdentityNoticeCheckbox.tsx');
check('the box that says the notices were read links ours', noticeBox.includes('href="/privacy"'));
check(
  "and the provider's own notice and terms",
  noticeBox.includes('DIDIT_LEGAL_LINKS.verificationPrivacyNotice') && noticeBox.includes('DIDIT_LEGAL_LINKS.verificationTerms'),
);
check(
  'both places that can start a verification show it',
  identityAction.includes('<IdentityNoticeCheckbox') && beforeSubmit.includes('<IdentityNoticeCheckbox'),
);
check('the identity step does not start before the box is ticked', /disabled=\{busy \|\| !acknowledged\}/.test(identityAction));
check('and the form does not start it either', /return input\.acknowledged \? null : 'notices';/.test(repoFile('app/src/lib/kyb/applicant-journey.ts')));

console.log(failures === 0 ? '\nprivacy notice smoke: all checks passed' : `\nprivacy notice smoke: ${failures} FAILED`);
process.exit(failures === 0 ? 0 : 1);
