import { redirect } from 'next/navigation';

/** The list of steps for each participant is now part of Get access: one path, in four steps. */
export default function GetAccessRedirect() {
  redirect('/app/apply');
}
