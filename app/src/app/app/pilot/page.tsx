import { redirect } from 'next/navigation';

/** The testnet onboarding page is now part of Get access: one path, in four steps. */
export default function GetAccessRedirect() {
  redirect('/app/apply');
}
