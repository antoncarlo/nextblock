'use client';

import { useEffect } from 'react';

/**
 * The reflection on a glass card follows the mouse: this writes the pointer position on the
 * card under it, and the stylesheet paints the light there. Mouse only: on touch screens and
 * with reduced motion it does nothing, and the card stays at rest.
 */
export function GlassLight() {
  useEffect(() => {
    const mouse = window.matchMedia('(hover: hover) and (pointer: fine)');
    const calm = window.matchMedia('(prefers-reduced-motion: reduce)');
    if (!mouse.matches || calm.matches) return;

    let frame = 0;
    let latest: PointerEvent | null = null;

    const paint = () => {
      frame = 0;
      const event = latest;
      if (!event || !(event.target instanceof Element)) return;
      const card = event.target.closest<HTMLElement>('.glass, .card-institutional, .glass-dark');
      if (!card) return;
      const box = card.getBoundingClientRect();
      card.style.setProperty('--glass-x', `${Math.round(event.clientX - box.left)}px`);
      card.style.setProperty('--glass-y', `${Math.round(event.clientY - box.top)}px`);
    };

    const onMove = (event: PointerEvent) => {
      latest = event;
      if (!frame) frame = requestAnimationFrame(paint);
    };

    document.addEventListener('pointermove', onMove, { passive: true });
    return () => {
      document.removeEventListener('pointermove', onMove);
      if (frame) cancelAnimationFrame(frame);
    };
  }, []);

  return null;
}
