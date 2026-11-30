'use client';

import { VerificationType, VERIFICATION_CONFIG } from '@/config/constants';

interface VerificationBadgeProps {
  type: VerificationType | number;
  size?: 'sm' | 'md';
}

export function VerificationBadge({ type, size = 'sm' }: VerificationBadgeProps) {
  const config = VERIFICATION_CONFIG[type as VerificationType] ?? VERIFICATION_CONFIG[VerificationType.ON_CHAIN];

  return (
    <span className={`glass-pill font-medium ${size === 'sm' ? '' : 'text-sm'}`}>
      <span className={`h-1.5 w-1.5 rounded-full ${config.dotColor}`} />
      {config.label}
    </span>
  );
}

/**
 * Compact dot-only version for vault cards.
 */
export function VerificationDot({ type }: { type: VerificationType | number }) {
  const config = VERIFICATION_CONFIG[type as VerificationType] ?? VERIFICATION_CONFIG[VerificationType.ON_CHAIN];

  return (
    <span
      className={`inline-block h-2 w-2 rounded-full ${config.dotColor}`}
      title={config.label}
    />
  );
}
