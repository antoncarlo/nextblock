/**
 * Who is responsible for the personal data, and which version of the privacy notice is
 * in force.
 *
 * DATA_CONTROLLER holds what the owner states, never a guess. When it is null the notice
 * does not describe identity verification and Didit cannot run live (see
 * lib/identity/didit.ts), because real people must be told who is responsible before
 * their documents and face are processed.
 *
 * Naming a controller also publishes what the notice says about the Didit account: the
 * console settings in docs/IDENTITY_VERIFICATION.md have to be in place with it. If the
 * controller changes, the notice, its version and the Didit account change too.
 */

export interface DataController {
  /** Full legal name of the company, or of the person if there is no company. */
  legalName: string;
  /** Registered office, or postal address. */
  address: string;
  /** Company or register number, when there is one. */
  registration?: string;
}

export const DATA_CONTROLLER: DataController | null = {
  legalName: 'Anton Carlo Santoro',
  address: 'Via Po 31 C, 00198 Roma, Italy',
};

/** The general address, published on the legal pages and in the site footer. */
export const PRIVACY_CONTACT_EMAIL = 'info@nextblock.finance';

/** Change it whenever the notice changes: applicants sign the version they were shown. */
export const PRIVACY_NOTICE_VERSION = '2026-11-29';
