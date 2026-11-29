# Company identity verification (Didit)

How KYB works with Didit connected, what it guarantees, what it does not, and how to switch it on.

## Scope

Every NextBlock applicant (cedant, syndicate, institutional LP) is a company, so one Didit **business** workflow covers them. The people behind the company are verified inside that workflow by Didit.

This module covers: opening a verification for an application, receiving its status, showing it to the applicant and the KYC operator, and making an approval depend on it.

It does not cover, and nothing here does: approving an application automatically, writing the on-chain whitelist, replacing sanctions screening (which still runs at approval, see `app/src/lib/sanctions`), or deciding who is legally responsible for the KYC. That last point is a contract and legal question to settle with the provider and a lawyer.

## Flow

**The direct path.** The application form tells the applicant who collects what, gives NextBlock's privacy notice and Didit's two notices, and asks to tick that they have been read; it can be sent only with the application's wallet connected. Sending it saves the application and at once asks that wallet to sign a message that binds the wallet, the role, the time, a single-use nonce and the version of the privacy notice. The server opens a Didit session with the application id as `vendor_data` and the browser goes to Didit's hosted page, with no screen in between. Nothing else about the application is sent to Didit.

**Finishing later.** If the signature is refused, something fails or the applicant leaves, the application stays. Browsing stays free. While a step is left, a reminder under the header of the app pages, the notification bell (no signature needed) and a mark on the **Apply** menu entry lead back to the apply page, where **Verify your company** (or **Continue verification**) asks for the notices again and starts the same steps. What needs an approved application stays locked by the on-chain roles, which are granted only after approval.

Didit posts status changes to `/api/kyb/identity/webhook`. The KYC operator sees the status in the review queue, next to the company name, registration number and country as the registry reports them. A different name, or company data typed in by the applicant instead of read from a register, is flagged.

When the operator approves, the server asks Didit for the session's current result and applies the gate below. Sanctions and wallet screening then run as before. The whitelist write stays a separate act of the KYC operator.

## What decides an approval

| Didit settings | Where | Effect on approval |
| - | - | - |
| none set | anywhere | none: approvals work as before |
| partly set | anywhere | blocked until fixed |
| `live` while no data controller is named | anywhere | counts as partly set: blocked, and no session can be opened |
| `sandbox` | production | none, and the queue says the result is not evidence |
| `sandbox` | preview, local, CI | the gate applies, so the flow can be exercised |
| `live`, data controller named | anywhere | the gate applies |

When the gate applies, the newest session opened under the current environment and workflow must be, in Didit's answer at that moment: the same session, a business verification, the configured workflow, this application (`vendor_data`) and `Approved`. In `live` it must also have been confirmed as live by a signed webhook and carry no sandbox scenario. If Didit cannot be reached, the approval is refused.

## Guarantees, and where they are tested

| Property | Enforced in | Tested by |
| - | - | - |
| Only the application's wallet can start its verification | `api/kyb/identity/session` | signature rules: `wallet-signature-smoke.ts`; the route itself not yet against a database |
| Nobody is verified live without a notice naming the controller | `diditConfigFromEnv` | `identity-smoke.ts`, `providers-smoke.ts` |
| The applicant starts only after ticking the notices, and signs the notice version | `IdentityNoticeCheckbox`, `submitBlocker`, `identityAuthMessage`, session route | `identity-smoke.ts`, `privacy-notice-smoke.ts` |
| Sending the form opens the verification, and a step left to do is announced across the app | `lib/kyb/applicant-journey.ts`, apply page, `VerificationReminder`, `NotificationBell`, `Header` | `applicant-journey-smoke.ts` (rules and wiring; screens checked by hand in a local build) |
| A webhook is accepted only if a signature over the whole body is valid | `verifyDiditWebhook` | `identity-smoke.ts`, plus a check against Didit's published reference code |
| The envelope-only `X-Signature-Simple` is never accepted | `verifyDiditWebhook` | `identity-smoke.ts` |
| A replayed webhook is refused, even with a fresh `X-Timestamp` header | signed `timestamp` check | `identity-smoke.ts` |
| An older or repeated event never overwrites a newer status | `isNewerEvent` | `identity-smoke.ts` |
| An approval never rests on the stored status | `checkIdentityForApproval` | `identity-smoke.ts` (gate rules) |
| Another application's, workflow's or a personal session never passes | `evaluateIdentityGate` | `identity-smoke.ts` |
| Sandbox results never decide a production approval | `evaluateIdentityGate` | `identity-smoke.ts` |
| A webhook never approves an application or touches the chain | webhook route writes one table only | by construction |

Not tested yet: the real round trip with Didit (session creation, hosted flow, webhook delivery, decision read), and the session, review and queue routes against a database (the webhook route was exercised on a running server without one: signature rejections, ignored events, and a retry answer when storage is missing). These need the steps below. The request and response shapes follow Didit's documentation as read on 2026-11-29; the documentation shows statuses both as `Approved` and `APPROVED`, and both are read.

## Data kept

Per session: its id and hosted link, workflow, environment, status, and the company's name, registration number, country and registry status. No officer or owner names, no documents, no biometrics, no raw payloads: those stay in the Didit account. The table is readable only by the server (row-level security with no client policy).

Didit acts as processor and NextBlock as controller. The data processing addendum is part of the business terms accepted at registration (https://didit.me/terms/business). Didit's documents, read on 2026-11-29, put processing in the European Union (Ireland) by default, with some sub-processors in the United States. The notice and the open legal points are in [PRIVACY.md](PRIVACY.md).

## Limits and costs

An application can open at most three sessions per environment and workflow, an unfinished one is resumed instead of replaced, and session requests are rate limited. Each can cost a registry check at Didit's prices.

## The database table

`supabase/migrations/20261130090000_0019_identity_verifications.sql` creates it. **It is already in production:** the Supabase integration with GitHub applies new migrations when they reach `main`, so merging a migration is applying it. The header inside that file still says it is not applied; the file is left as it is because an applied migration is not edited.

## Switching it on (live)

In this order. Keys go only into Vercel, never into the repository or a message. Steps 2 to 5 come **before** merging the change that names the data controller, because from that merge on the published notice says they are in place.

1. The data controller is named in `app/src/lib/legal/controller.ts`. After the merge and deploy, check that `/privacy` shows who is responsible and describes the verification. A later change of controller also needs a new `PRIVACY_NOTICE_VERSION`.
2. In the Didit console, use a **live** application, with its data location in the European Union.
3. **Settings > Data and privacy > Biometric consent: Always.** The default, Auto, shows the explicit consent step only to people covered by Illinois, Texas or Colorado law.
4. **App settings > Data retention:** 12 months or less. Leave biometric-template retention off.
5. **Organization settings > General > Privacy and data use:** turn off "Allow Didit to use my organization's verification data to improve models". It is on by default. Do not turn on fraud-signal sharing.
6. The **Business Verification** workflow: company registry, company AML, key people. Its configuration is described below. Its id is not written here: see the warning below.
7. The webhook destination `https://www.nextblock.finance/api/kyb/identity/webhook`, subscribed to `status.updated` and `data.updated` (version v3). Its signing secret is read in the console.
8. In Vercel, add `DIDIT_API_KEY` (the live application's key), `DIDIT_WEBHOOK_SECRET`, `DIDIT_KYB_WORKFLOW_ID` and `DIDIT_ENVIRONMENT=live`, then redeploy.
9. The admin system status page then shows `identity` as `live`.
10. First live verification: use a real company and real people who agreed to take part, because it is real processing and it is billed. In the Didit console, check that each person's session records the biometric consent as given.

Steps 3 to 5 are what the published notice says about the account. If one of them is changed later, the notice has to change with it.

## The workflows, as configured on 2026-11-29

Both are published in the live application and were read back after saving.

| Workflow | What it does |
| - | - |
| Business verification | Company registry with beneficial owners (the UBOs tier) in AE, BB, BM, BS, CH, DE, ES, FR, GB, GG, GI, IE, IM, IT, JE, KN, KY, LI, LU, MT, NL, SE, US, VG, and the Lite tier in SG; **only these countries are accepted**. Company AML screening. Key people: pre-filled from the register; beneficial owners holding 25% or more must pass the person flow and are e-mailed their link; the parent waits for all of them and is declined if one is; officers are not asked for documents. A company typed in by hand goes to review. |
| Key person check | Identity document, passive liveness, face match. No IP analysis. **Face search is switched off** on the liveness step, so no face template is kept for matching other verifications. |

Didit screens each officer and beneficial owner against AML sources as part of the business flow. Adding a country, a check or the face search changes what the privacy notice has to say.

**Keep the workflow ids private.** A workflow's public link is its id in another encoding, and whoever has it can start verifications on the account. The ids go into Vercel, not into this repository.

Prices in Didit's registry catalog that day: UBOs USD 9.00 per company in the countries above (SG Lite USD 3.00, manual entry USD 0.75). Screening and the person flow are billed on top, per check and per person. The console's price summary for the business workflow showed USD 2.20, which does not match the catalog tier: confirm on the first real session.

A **sandbox** application (its own key, workflow and webhook secret, with `DIDIT_ENVIRONMENT=sandbox`) can be used outside production to exercise the flow. Use Didit's sample documents there: Didit stores what is uploaded as in live. Sandbox sessions never count in live.

## When something goes wrong

| What happens | Behaviour | What to do |
| - | - | - |
| A webhook is lost | the queue shows an old status; approving or resuming re-reads Didit | nothing, or resend it from the Didit console |
| Didit is unreachable at approval | the approval is refused | retry |
| `live` approval refused: no signed live event | the session has no confirmed environment | resend the webhook from the Didit console |
| System status says live needs a data controller | no session opens and approvals are blocked | name the controller (step 1), or remove the Didit variables to return to manual review |
| An applicant sees "the privacy notice has changed" | the page they had open is older than the notice | reload the page |
| The webhook secret is rotated | for 24 hours both secrets verify | update `DIDIT_WEBHOOK_SECRET` within that time |
| The table is missing in a project without the GitHub integration | sessions and gated approvals fail with a storage error; the queue and status still load | apply the migration |
| A company's register has no ownership data | Didit delivers the basic profile | judge ownership from the documents |
