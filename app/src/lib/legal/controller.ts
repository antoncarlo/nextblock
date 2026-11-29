/**
 * Who is responsible for the personal data, and which version of the privacy notice is
 * in force.
 *
 * DATA_CONTROLLER stays null until the owner states the legal person: it is never
 * guessed. While it is null the notice does not describe identity verification and
 * Didit cannot run live (see lib/identity/didit.ts), because real people must be told
 * who is responsible before their documents and face are processed.
 *
 * Naming a controller also publishes what the notice says about the Didit account, so
 * do it together with the console settings in docs/IDENTITY_VERIFICATION.md.
 */

export interface DataController {
  /** Full legal name of the company, or of the person if there is no company. */
  legalName: string;
  /** Registered office, or postal address. */
  address: string;
  /** Company or register number, when there is one. */
  registration?: string;
}

export const DATA_CONTROLLER: DataController | null = null;

/** The address already published on the legal pages and in the site footer. */
export const PRIVACY_CONTACT_EMAIL = 'nextblock@financier.com';

/** Change it whenever the notice changes: applicants sign the version they were shown. */
export const PRIVACY_NOTICE_VERSION = '2026-11-29';
