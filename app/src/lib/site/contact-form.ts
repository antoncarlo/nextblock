/** What a visitor can write about, as listed in the contact form. Shared by the form and the route that sends it. */
export const CONTACT_SUBJECTS = ['A portfolio', 'Investing', 'Becoming a Syndicate', 'Security', 'Press'] as const;

export type ContactSubject = (typeof CONTACT_SUBJECTS)[number];
