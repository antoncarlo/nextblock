import { redirect } from 'next/navigation';

/** The old grid of vaults by Syndicate was a second Market: the Market is the one list. */
export default function SyndicatesIndex() {
  redirect('/app');
}
