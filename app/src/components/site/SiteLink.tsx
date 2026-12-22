'use client';

import { useState } from 'react';
import type { ComponentProps } from 'react';
import Link from 'next/link';

/**
 * A link of the header and the footer. Those two hold some forty links, and fetching every page
 * behind them as soon as one opens crowds the connection the reader needs for the next click.
 * The page behind a link is fetched when the pointer, a finger or the keyboard reaches it.
 * Author: Anton Carlo Santoro
 */
export function SiteLink(props: Omit<ComponentProps<typeof Link>, 'prefetch' | 'onPointerEnter' | 'onFocus'>) {
  const [reached, setReached] = useState(false);
  const reach = () => setReached(true);
  return <Link {...props} prefetch={reached ? null : false} onPointerEnter={reach} onFocus={reach} />;
}
