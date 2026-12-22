# NextBlock privacy notice

Live version: https://www.nextblock.finance/privacy

The text has one source: [`app/src/lib/legal/privacy-notice.ts`](../app/src/lib/legal/privacy-notice.ts).
This file does not repeat it, because the two copies drifted. It records where each statement
is true, what has to happen before live identity verification, and what a lawyer still has to decide.
The notice has not been reviewed by external counsel.

## Changing it

Change the notice in the same commit as the behaviour it describes, then set
`PRIVACY_NOTICE_VERSION` in [`controller.ts`](../app/src/lib/legal/controller.ts) to the new
date. `app/scripts/privacy-notice-smoke.ts` (run in CI) checks what the repository can show:
the retention job, the backup workflow, the links in the forms and the shape of the text.

## Where each statement is true

Checked on 2026-11-29 against the code, the production database (structure, policies and
row counts only) and the providers' published documents.

| Statement | Where |
| - | - |
| Visit data, with the IP address in full | `app/src/middleware.ts`, `api/track/pageview`, `api/track/event` |
| Interaction data with the label of what was clicked | `components/analytics/TrackerScript.tsx`, table `site_events` |
| Waitlist name and e-mail, welcome message through Resend | `components/landing/WaitlistForm.tsx`; `supabase/functions/send-welcome-email/` (a merge to `main` publishes it, through the Supabase integration with GitHub, as seen on 2026-11-29) |
| Welcome message images come from lovable.app | `supabase/functions/send-welcome-email/message.ts` |
| Application fields and reinsurer onboarding profile | tables `kyb_applications`, `cedant_profiles` |
| Application details e-mailed to NextBlock when configured | `api/kyb/applications` (`KYB_NOTIFY_EMAIL`) |
| Review records and sanctions screening | `api/kyb/applications/[id]/review`, `api/sanctions/rescreen`, `lib/sanctions/` |
| Monthly rescreen of approved applications | `.github/workflows/scheduled-jobs.yml` |
| E-mail sign-in | `hooks/useEmailSession.tsx`, tables `app_users`, `app_user_roles`, `app_user_wallets` |
| Documents in private storage | buckets `portfolio-documents`, `bordereau-files`, `claim-evidence`: not public, no browser policy |
| Public record on IPFS | `lib/ipfs/pinata.ts`, `lib/portfolio/manifest.ts` |
| Request counters and single-use codes | `lib/rate-limit.ts`, tables `kyb_rate_limit_windows`, `kyb_operator_nonces` |
| Cookie and browser storage | `app/src/middleware.ts`; `localStorage` and `sessionStorage` uses in `app/src` |
| Typefaces served from our own address, no outside font host | `app/src/lib/site/fonts.ts` (next/font), `app/next.config.ts` (font-src) |
| Database in Frankfurt | Supabase project region `eu-central-1` |
| What a browser can reach | row-level security on every public table; policies exist for the waitlist, a user's own account rows and the administrator role |
| 13 months, then deletion; temporary rows after a day | `api/admin/retention`, daily job `data-retention` (needs the `CRON_SECRET` repository secret) |
| What NextBlock stores from a verification | table `kyb_identity_verifications`, `lib/identity/` |
| What is checked on the company and its people, who gets a face check, face search off | the live workflows in the Didit account, read back on 2026-11-29; see [IDENTITY_VERIFICATION.md](IDENTITY_VERIFICATION.md) |
| Didit: processor role, EU (Ireland), sub-processors, transfers | https://didit.me/terms/business (data processing addendum, part of the terms accepted at registration), https://didit.me/terms/sub-processors, https://docs.didit.me/console/data-retention |
| Didit: biometric data and consent | https://didit.me/terms/biometric-data-policy, https://docs.didit.me/getting-started/biometric-consent |

## Before live identity verification

The notice describes Didit only when `DATA_CONTROLLER` is set, and while it is not set Didit
cannot run live. The controller is a natural person. Naming one publishes statements about the
Didit account, so the settings in [IDENTITY_VERIFICATION.md](IDENTITY_VERIFICATION.md) have
to be in place before that change is merged:
consent asked of everyone, retention of 12 months or less, model training switched off,
fraud network not joined, no retention of face templates.

## Open points for counsel

These are choices, not facts. The notice states a position on the first two.

| Point | Why it is open |
| - | - |
| Criminal-offence data | The person screening includes criminal and adverse media sources (https://docs.didit.me/business-verification/aml). Under Article 10 GDPR, data about offences may be processed only under official authority or where Union or Member State law authorises it, and Italy lists the cases. The workflow settings read through the API list no option to leave those sources out; the rest of the Didit console was not checked for one. Counsel to confirm a basis, or the screening has to change, before real people are screened. |
| A natural person as controller | No company stands between the controller and the responsibility for the data, biometric data of other people included. Counsel to confirm this before real verifications, the address published (a postal address is given), and whether anyone else decides on the processing. When a company takes over, change the controller, the notice, its version and the Didit account. |
| Legal bases | Proposed by the engineering side from what each processing does. In particular, whether NextBlock is bound by anti-money-laundering law changes the basis for screening and verification. |
| Consent for the face check | When an approval requires verification and there is no other way to be reviewed, consent may not count as freely given (Article 7(4) and recital 43 GDPR). Either offer a review without biometrics or rely on a different exception of Article 9(2). |
| Visit statistics without consent | `nb_sid` and the full IP address are used for statistics without asking first. Under the ePrivacy rules and the Italian Garante's cookie guidance, first-party statistics are treated as technical only under conditions that include masking the IP address. Either truncate it before storing or ask for consent. |
| Retention of applications and documents | No period and no automatic deletion exist. |
| Processor agreements and transfer safeguards | Not verified for Supabase, Vercel, Resend, Pinata or Google. |
| Terms of Service and risk text | Not reviewed in this pass. |
| Data protection impact assessment | Likely required for biometric processing. None exists. |

The template in [`legal/04-privacy-notice.md`](legal/04-privacy-notice.md) is an older draft
with unfilled fields and is not published.

## Requests

Requests go to the contact address in the notice. To delete a person's data, remove the rows
in the tables above and the files in storage; for a Didit session use its deletion with
`deletion_instruction: "privacy_erasure"`. Blockchain records and IPFS publications cannot
be deleted.
