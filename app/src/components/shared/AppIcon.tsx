import Image from 'next/image';
import { iconUrl, type IconName } from '@/lib/icons/icons8';

/**
 * One of the site's icons, served by the site itself. Decorative unless given a label:
 * the words next to it, or the button around it, already say what it means.
 */
export function AppIcon({
  name,
  size = 24,
  color = '1B3A6B',
  label,
  className,
  style,
}: {
  name: IconName;
  size?: number;
  color?: string;
  label?: string;
  className?: string;
  style?: React.CSSProperties;
}) {
  return (
    <Image
      src={iconUrl(name, color)}
      width={size}
      height={size}
      alt={label ?? ''}
      aria-hidden={label ? undefined : true}
      className={className}
      style={{ display: 'inline-block', flexShrink: 0, verticalAlign: 'middle', ...style }}
    />
  );
}
