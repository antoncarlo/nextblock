'use client';

import { useEffect } from 'react';
import { useRouter } from 'next/navigation';
import { engraveShip } from '@/components/home/engraving';

/**
 * What moves on the public site, and nothing else: on the first visit of a session the ship of the
 * home engraves itself and its lanterns light, without ever covering the page; it then drifts a
 * little slower than the page, and the three steps of "How does NextBlock work?" change with the scroll while
 * the section stays in place. Links inside the written pages move between pages without a reload.
 * With reduced motion everything stays still and readable.
 * Author: Anton Carlo Santoro
 */
export function SiteBehaviours({ path }: { path: string }) {
  const router = useRouter();

  useEffect(() => {
    const root = document.getElementById('site-root');
    const main = document.getElementById('main');
    if (!root || !main) return;
    const cleanups: Array<() => void> = [];
    const calm = window.matchMedia('(prefers-reduced-motion: reduce)').matches;

    // Links written in the pages: same site, same tab, no modifier key.
    const onClick = (event: MouseEvent) => {
      if (event.defaultPrevented || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
      const anchor = (event.target as Element | null)?.closest?.('a');
      if (!anchor || anchor.target || anchor.hasAttribute('download')) return;
      const href = anchor.getAttribute('href');
      if (!href || !href.startsWith('/') || href.startsWith('//')) return;
      event.preventDefault();
      router.push(href);
    };
    main.addEventListener('click', onClick);
    cleanups.push(() => main.removeEventListener('click', onClick));

    const engraving = main.querySelector<HTMLElement>('.hero .eng');
    if (engraving) {
      // On a phone the drawing is a third as wide: a map at half size looks the same and is a quarter of the weight.
      const map = window.innerWidth <= 900 ? '/assets/home/engraving-map-phone.webp' : '/assets/home/engraving-map.webp';
      const stop = engraveShip(engraving, { map });
      cleanups.push(() => stop?.(false));
    }
    if (engraving && !calm) {
      let frame = 0;
      const onScroll = () => {
        window.cancelAnimationFrame(frame);
        frame = window.requestAnimationFrame(() => {
          if (window.scrollY < 900) engraving.style.transform = `translateY(${window.scrollY * 0.2}px)`;
        });
      };
      window.addEventListener('scroll', onScroll, { passive: true });
      cleanups.push(() => {
        window.cancelAnimationFrame(frame);
        window.removeEventListener('scroll', onScroll);
      });
    }

    const run = main.querySelector<HTMLElement>('.run');
    if (run) {
      const items = Array.from(run.querySelectorAll<HTMLElement>('.st li'));
      const layers = Array.from(run.querySelectorAll<HTMLElement>('[data-i]'));
      const set = (index: number) => {
        items.forEach((item, k) => item.classList.toggle('on', k === index));
        layers.forEach((layer) => layer.classList.toggle('on', Number(layer.dataset.i) === index));
      };
      items.forEach((item, index) => {
        const onEnter = () => set(index);
        item.addEventListener('mouseenter', onEnter);
        cleanups.push(() => item.removeEventListener('mouseenter', onEnter));
      });
      if (!calm && window.innerWidth > 900) {
        run.classList.add('live');
        const onScroll = () => {
          const rect = run.getBoundingClientRect();
          const progress = -rect.top / (rect.height - window.innerHeight);
          if (progress >= 0 && progress <= 1) set(Math.min(items.length - 1, Math.floor(progress * items.length)));
        };
        window.addEventListener('scroll', onScroll, { passive: true });
        cleanups.push(() => {
          window.removeEventListener('scroll', onScroll);
          run.classList.remove('live');
        });
      }
    }

    return () => cleanups.forEach((cleanup) => cleanup());
  }, [path, router]);

  return null;
}
