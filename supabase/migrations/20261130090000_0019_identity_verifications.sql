-- NextBlock KYB identity verification (Didit).
-- Author: Anton Carlo Santoro
--
-- IMPORTANT: this migration is VERSIONED ONLY. It must not be applied to the
-- remote Supabase project until the owner has reviewed it and explicitly
-- authorized the apply step. Until it is applied, and while the Didit variables
-- are unset, nothing reads or writes this table.
--
-- Design notes:
--   * One row per verification session opened for a KYB application.
--   * Data minimisation: the session, its status and the company's public
--     registry record. No officer or beneficial-owner names, no documents, no
--     biometrics and no raw provider payloads: those stay with the provider.
--   * session_url is the hosted verification link. Anyone holding it can open
--     the session, so it is returned only to the wallet that signed for it.
--   * status is a cache fed by signed webhooks. An approval is decided on the
--     answer fetched from the provider at that moment, never on this column.
--   * RLS is enabled with NO policy for anon or authenticated: only the server
--     route handlers, with the service-role key, can read or write.

create table public.kyb_identity_verifications (
  id uuid primary key default gen_random_uuid(),
  application_id uuid not null references public.kyb_applications (id) on delete cascade,
  provider text not null default 'didit' check (provider = 'didit'),
  session_id text not null unique check (session_id ~ '^[A-Za-z0-9_-]{1,100}$'),
  session_url text not null check (session_url like 'https://%' and char_length(session_url) <= 2000),
  workflow_id text not null check (char_length(workflow_id) between 1 and 100),
  -- The environment configured when the session was opened, and the one the
  -- provider's signed events report. Sandbox outcomes are simulated.
  environment text not null check (environment in ('sandbox', 'live')),
  observed_environment text check (observed_environment in ('sandbox', 'live')),
  status text not null default 'not_started' check (status in (
    'not_started', 'in_progress', 'awaiting_user', 'in_review', 'approved',
    'declined', 'resubmitted', 'abandoned', 'expired', 'kyc_expired'
  )),
  -- Ordering and idempotency of webhook deliveries (unix seconds).
  provider_changed_at bigint,
  last_event_id text check (char_length(last_event_id) <= 100),
  -- The company as the registry reports it, for comparison with the application.
  company_name text check (char_length(company_name) <= 300),
  company_registration_number text check (char_length(company_registration_number) <= 100),
  company_country_code text check (char_length(company_country_code) <= 8),
  company_registry_status text check (char_length(company_registry_status) <= 60),
  company_from_registry boolean,
  -- Set when an application approval was allowed on the strength of this session.
  used_for_approval_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

comment on table public.kyb_identity_verifications is
  'Provider identity-verification sessions for KYB applications (status cache and public registry data only).';

create index kyb_identity_verifications_application_idx
  on public.kyb_identity_verifications (application_id, created_at desc);

create trigger kyb_identity_verifications_touch
  before update on public.kyb_identity_verifications
  for each row execute function public.kyb_touch_updated_at();

alter table public.kyb_identity_verifications enable row level security;
