# Company identity verification (Didit)

How KYB works with Didit connected, what it guarantees, what it does not, and how to switch it on.

## Scope

Every NextBlock applicant (cedant, syndicate, institutional LP) is a company, so one Didit **business** workflow covers them. The people behind the company are verified inside that workflow by Didit.

This module covers: opening a verification for an application, receiving its status, showing it to the applicant and the KYC operator, and making an approval depend on it.

It does not cover, and nothing here does: approving an application automatically, writing the on-chain whitelist, replacing sanctions screening (which still runs at approval, see `app/src/lib/sanctions`), or deciding who is legally responsible for the KYC. That last point is a contract and legal question to settle with the provider and a lawyer.

## Flow

An applicant with an open application sees **Verify your company** next to its status on the apply page. Starting it needs a signature from the application's wallet over a message that binds the wallet, the role, the time and a single-use nonce. The server opens a Didit session with the application id as `vendor_data` and sends the applicant to Didit's hosted page. Nothing else about the application is sent to Didit.

Didit posts status changes to `/api/kyb/identity/webhook`. The KYC operator sees the status in the review queue, next to the company name, registration number and country as the registry reports them. A different name, or company data typed in by the applicant instead of read from a register, is flagged.

When the operator approves, the server asks Didit for the session's current result and applies the gate below. Sanctions and wallet screening then run as before. The whitelist write stays a separate act of the KYC operator.

## What decides an approval

| Didit settings | Where | Effect on approval |
| - | - | - |
| none set | anywhere | none: approvals work as before |
| partly set | anywhere | blocked until fixed |
| `sandbox` | production | none, and the queue says the result is not evidence |
| `sandbox` | preview, local, CI | the gate applies, so the flow can be exercised |
| `live` | anywhere | the gate applies |

When the gate applies, the newest session opened under the current environment and workflow must be, in Didit's answer at that moment: the same session, a business verification, the configured workflow, this application (`vendor_data`) and `Approved`. In `live` it must also have been confirmed as live by a signed webhook and carry no sandbox scenario. If Didit cannot be reached, the approval is refused.

## Guarantees, and where they are tested

| Property | Enforced in | Tested by |
| - | - | - |
| Only the application's wallet can start its verification | `api/kyb/identity/session` | signature rules: `wallet-signature-smoke.ts`; the route itself not yet against a database |
| A webhook is accepted only if a signature over the whole body is valid | `verifyDiditWebhook` | `identity-smoke.ts`, plus a check against Didit's published reference code |
| The envelope-only `X-Signature-Simple` is never accepted | `verifyDiditWebhook` | `identity-smoke.ts` |
| A replayed webhook is refused, even with a fresh `X-Timestamp` header | signed `timestamp` check | `identity-smoke.ts` |
| An older or repeated event never overwrites a newer status | `isNewerEvent` | `identity-smoke.ts` |
| An approval never rests on the stored status | `checkIdentityForApproval` | `identity-smoke.ts` (gate rules) |
| Another application's, workflow's or a personal session never passes | `evaluateIdentityGate` | `identity-smoke.ts` |
| Sandbox results never decide a production approval | `evaluateIdentityGate` | `identity-smoke.ts` |
| A webhook never approves an application or touches the chain | webhook route writes one table only | by construction |

Not tested yet: the real round trip with Didit (session creation, hosted flow, webhook delivery, decision read), the migration on a database, and the session, review and queue routes against a database (the webhook route was exercised on a running server without one: signature rejections, ignored events, and a retry answer when storage is missing). These need the steps below. The request and response shapes follow Didit's documentation as read on 2026-11-29; the documentation shows statuses both as `Approved` and `APPROVED`, and both are read.

## Data kept

Per session: its id and hosted link, workflow, environment, status, and the company's name, registration number, country and registry status. No officer or owner names, no documents, no biometrics, no raw payloads: those stay with Didit. The table is readable only by the server (row-level security with no client policy).

**Before real users:** the privacy notice must name Didit as a processor and describe the document and face checks, and the data-processing terms with Didit must be in place. Didit's pages read on 2026-11-29 did not state where data is stored: ask before going live.

## Limits and costs

An application can open at most three sessions per environment and workflow, an unfinished one is resumed instead of replaced, and session requests are rate limited. Each can cost a registry check at Didit's prices.

## Switching it on

In this order, because the webhook needs the deployed address.

1. Merge and deploy. With no Didit variables set, the site behaves as before.
2. Apply `supabase/migrations/20261130090000_0019_identity_verifications.sql` to the project.
3. In Didit, in a **sandbox** application: create a **Business Verification** workflow with company registry lookup, company AML and key people. Copy its workflow id.
4. In the same application, add a webhook destination `https://www.nextblock.finance/api/kyb/identity/webhook` subscribed to `status.updated` and `data.updated`. Copy its signing secret.
5. In Vercel, add `DIDIT_API_KEY` (the sandbox application's key), `DIDIT_WEBHOOK_SECRET`, `DIDIT_KYB_WORKFLOW_ID` and `DIDIT_ENVIRONMENT=sandbox`, then redeploy. Keys go only there, never in the repository or in a message.
6. The admin system status page then shows `identity` as `dev-fixture` (sandbox).

Use Didit's sample documents in sandbox: Didit stores what is uploaded there like in live.

Going live means a live Didit application (its own key, workflow and webhook secret) and `DIDIT_ENVIRONMENT=live`. Sandbox sessions stop counting at that moment.

## When something goes wrong

| What happens | Behaviour | What to do |
| - | - | - |
| A webhook is lost | the queue shows an old status; approving or resuming re-reads Didit | nothing, or resend it from the Didit console |
| Didit is unreachable at approval | the approval is refused | retry |
| `live` approval refused: no signed live event | the session has no confirmed environment | resend the webhook from the Didit console |
| The webhook secret is rotated | for 24 hours both secrets verify | update `DIDIT_WEBHOOK_SECRET` within that time |
| The migration is not applied while variables are set | sessions and gated approvals fail with a storage error; the queue and status still load | apply the migration |
| A company's register has no ownership data | Didit delivers the basic profile | judge ownership from the documents |
