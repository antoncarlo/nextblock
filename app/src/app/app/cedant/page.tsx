import { redirect } from 'next/navigation';

/** The cedant section opens on its dashboard: the bare address answered "not found". */
export default function CedantIndex() {
  redirect('/app/cedant/dashboard');
}
