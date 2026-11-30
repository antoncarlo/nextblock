import { redirect } from 'next/navigation';

/** The operator console lives in the application: the bare address answered "not found". */
export default function AdminIndex() {
  redirect('/app/admin');
}
