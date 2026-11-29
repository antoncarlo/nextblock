import { ICON_CREDIT } from '@/lib/icons/icons8';

/** The link the icons' free licence requires wherever they are used. */
export function IconsCredit() {
  return (
    <a href={ICON_CREDIT.href} target="_blank" rel="noopener noreferrer" style={{ color: 'inherit', textDecoration: 'underline' }}>
      {ICON_CREDIT.label}
    </a>
  );
}
