'use client';

import { useEffect } from 'react';
import { useRouter } from 'next/navigation';
import { engraveShip } from '@/components/home/engraving';

/**
 * What moves on the public site, and nothing else: on the first visit of a session the ship of the
 * home engraves itself and its lanterns light, without ever covering the page; it then drifts a
 * little slower than the page, and the three steps of "How does NextBlock work?" change as the section
 * passes, at the same pace as the rest of the page. The market figures count up to their value the first
 * time they are reached. A page reached by a link opens from its top. Links inside the written pages move between pages without a reload.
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

    // The page behind a written link is fetched when the pointer or the keyboard reaches it, once.
    const fetched = new Set<string>();
    const onReach = (event: Event) => {
      const anchor = (event.target as Element | null)?.closest?.('a');
      const href = anchor?.target ? null : anchor?.getAttribute('href')?.split('#')[0];
      if (!href || !href.startsWith('/') || href.startsWith('//') || href === path || fetched.has(href)) return;
      fetched.add(href);
      router.prefetch(href);
    };
    main.addEventListener('pointerover', onReach, { passive: true });
    main.addEventListener('focusin', onReach);
    cleanups.push(() => {
      main.removeEventListener('pointerover', onReach);
      main.removeEventListener('focusin', onReach);
    });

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
        // The section scrolls like every other: the page never holds still. The step shown follows
        // how far the section has travelled up the window.
        const onScroll = () => {
          const rect = run.getBoundingClientRect();
          const progress = (window.innerHeight * 0.8 - rect.top) / (rect.height * 0.75);
          if (progress >= 0 && progress <= 1) set(Math.min(items.length - 1, Math.floor(progress * items.length)));
        };
        window.addEventListener('scroll', onScroll, { passive: true });
        cleanups.push(() => window.removeEventListener('scroll', onScroll));
      }
    }

    // The written figure is the final one: search engines, readers without scripts and reduced motion see it as it is.
    const figures = Array.from(main.querySelectorAll<HTMLElement>('.fig b'));
    if (figures.length > 0 && !calm && 'IntersectionObserver' in window) {
      const running = new Map<Element, () => void>();
      // Set to zero as its first edge shows, counted once nearly all of it is in view.
      const prepare = (figure: HTMLElement) => {
        const text = figure.lastChild;
        const written = text?.textContent ?? '';
        const target = Number(/^\d+/.exec(written)?.[0]);
        if (!text || !target) return null;
        const unit = written.replace(/^\d+/, '');
        text.textContent = `0${unit}`;
        let frame = 0;
        let start: number | null = null;
        const step = (now: number) => {
          start ??= now;
          const done = Math.min(1, (now - start) / 1400);
          text.textContent = done < 1 ? `${Math.round(target * (1 - (1 - done) ** 4))}${unit}` : written;
          if (done < 1) frame = window.requestAnimationFrame(step);
        };
        running.set(figure, () => {
          window.cancelAnimationFrame(frame);
          text.textContent = written;
        });
        return () => {
          frame = window.requestAnimationFrame(step);
        };
      };
      const ready = new Map<Element, (() => void) | null>();
      const seen = new IntersectionObserver(
        (entries) =>
          entries.forEach((entry) => {
            if (!entry.isIntersecting) return;
            if (!ready.has(entry.target)) ready.set(entry.target, prepare(entry.target as HTMLElement));
            if (entry.intersectionRatio < 0.9) return;
            seen.unobserve(entry.target);
            ready.get(entry.target)?.();
          }),
        { threshold: [0, 0.9] },
      );
      figures.forEach((figure) => seen.observe(figure));
      cleanups.push(() => {
        seen.disconnect();
        running.forEach((stop) => stop());
      });
    }

    return () => cleanups.forEach((cleanup) => cleanup());
  }, [path, router]);

  return null;
}
