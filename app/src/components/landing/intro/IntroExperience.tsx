"use client";
import { useEffect, useId, useLayoutEffect, useRef } from "react";
import { animate, motion, useMotionValue, useMotionValueEvent, useTransform } from "framer-motion";
import { WORDMARK_BOX, WORDMARK_GLYPHS } from "./wordmarkGlyphs";

interface IntroExperienceProps {
  /** Fired when the camera starts moving through the letters: fade the page in now. */
  onReveal?: () => void;
  /** Fired when the opening is over: the parent removes the overlay. */
  onComplete: () => void;
}

const NAVY = "#1b2a4a";
const SESSION_KEY = "nb-intro-seen";

// Wordmark geometry, in the user units of the logo canvas.
const BOX_WIDTH = WORDMARK_BOX.x1 - WORDMARK_BOX.x0;
const CENTER_X = (WORDMARK_BOX.x0 + WORDMARK_BOX.x1) / 2;
const CENTER_Y = (WORDMARK_BOX.y0 + WORDMARK_BOX.y1) / 2;
// The camera flies through the shared stem of the "T" and the "B".
const FOCUS_X = 175;
const FOCUS_Y = CENTER_Y;
const STEM_HALF_WIDTH = 5.2;

// Defaults used for the server render, replaced on mount with the real viewport.
const DEFAULT_UNIT = 1.45; // screen px per logo unit
const DEFAULT_MAX_SCALE = 180;

// Timings, in seconds.
const FADE_IN = 0.35;
const HOLD = 0.55;
const ZOOM = 0.95;
const REVEAL_AT = 0.45; // after the zoom starts
const FADE_OUT = 0.2;

const useIsomorphicLayoutEffect = typeof window !== "undefined" ? useLayoutEffect : useEffect;

const easeInOutCubic = (t: number) => (t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2);

const wordmarkTransform = (p: number, unit: number, maxScale: number) => {
  const scale = unit * Math.pow(maxScale, easeInOutCubic(p));
  // Slide from the centre of the wordmark to the stem the camera goes through.
  const shift = Math.min(1, p * 3);
  const x = CENTER_X + (FOCUS_X - CENTER_X) * shift;
  const y = CENTER_Y + (FOCUS_Y - CENTER_Y) * shift;
  return `scale(${scale}) translate(${-x} ${-y})`;
};

/**
 * Landing opening: the NEXTBLOCK wordmark is a window cut into a navy field.
 * The camera moves through the letters until the page fills the screen.
 * Shown once per browser session and skipped when the visitor prefers reduced motion.
 */
const IntroExperience = ({ onReveal, onComplete }: IntroExperienceProps) => {
  const maskId = useId().replace(/:/g, "");
  const wordmarkRef = useRef<SVGGElement>(null);

  const progress = useMotionValue(0); // 0 = wordmark at rest, 1 = camera through the letters
  const unit = useMotionValue(DEFAULT_UNIT);
  const maxScale = useMotionValue(DEFAULT_MAX_SCALE);
  const glyphOpacity = useMotionValue(0);
  const overlayOpacity = useMotionValue(1);

  const transform = useTransform([progress, unit, maxScale], (values: number[]) =>
    wordmarkTransform(values[0], values[1], values[2]),
  );
  useMotionValueEvent(transform, "change", (value) => {
    wordmarkRef.current?.setAttribute("transform", value);
  });

  const callbacks = useRef({ onReveal, onComplete });
  useEffect(() => {
    callbacks.current = { onReveal, onComplete };
  }, [onReveal, onComplete]);

  useIsomorphicLayoutEffect(() => {
    const finish = () => {
      callbacks.current.onReveal?.();
      callbacks.current.onComplete();
    };

    let seen = false;
    try {
      seen = window.sessionStorage.getItem(SESSION_KEY) === "1";
    } catch {
      seen = false;
    }
    const reducedMotion = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    if (seen || reducedMotion) {
      finish();
      return;
    }
    // Remember the opening only once it has played to the end. Writing the flag
    // up front made a re-run of this effect (React StrictMode, fast refresh)
    // skip the animation it had just started.
    const finishAndRemember = () => {
      try {
        window.sessionStorage.setItem(SESSION_KEY, "1");
      } catch {
        // Private mode: the opening simply plays again on the next visit.
      }
      finish();
    };

    const vw = window.innerWidth;
    const vh = window.innerHeight;
    const wordmarkWidth = Math.max(240, Math.min(520, vw * 0.36));
    const pxPerUnit = wordmarkWidth / BOX_WIDTH;
    unit.set(pxPerUnit);
    // Scale until the stem alone covers the whole viewport.
    maxScale.set((0.75 * Math.hypot(vw, vh)) / (STEM_HALF_WIDTH * pxPerUnit));

    const controls = [
      animate(glyphOpacity, 1, { duration: FADE_IN, ease: "easeOut" }),
      animate(progress, 1, { duration: ZOOM, delay: FADE_IN + HOLD, ease: "linear" }),
      animate(overlayOpacity, 0, {
        duration: FADE_OUT,
        delay: FADE_IN + HOLD + ZOOM - FADE_OUT,
        ease: "easeOut",
      }),
    ];
    const revealTimer = window.setTimeout(
      () => callbacks.current.onReveal?.(),
      (FADE_IN + HOLD + REVEAL_AT) * 1000,
    );
    const doneTimer = window.setTimeout(finishAndRemember, (FADE_IN + HOLD + ZOOM) * 1000 + 40);

    return () => {
      controls.forEach((control) => control.stop());
      window.clearTimeout(revealTimer);
      window.clearTimeout(doneTimer);
    };
  }, [glyphOpacity, maxScale, overlayOpacity, progress, unit]);

  return (
    <motion.div
      aria-hidden="true"
      className="fixed inset-0 overflow-hidden pointer-events-none"
      style={{ zIndex: 100, opacity: overlayOpacity }}
    >
      <svg width="100%" height="100%" style={{ display: "block" }}>
        <defs>
          <mask id={maskId} maskUnits="userSpaceOnUse" x="0" y="0" width="100%" height="100%">
            <rect width="100%" height="100%" fill="#fff" />
            {/* Origin at the centre of the viewport, so the zoom needs no CSS transform origin. */}
            <svg x="50%" y="50%" overflow="visible">
              <motion.g fill="#000" style={{ opacity: glyphOpacity }}>
                <g
                  ref={wordmarkRef}
                  transform={wordmarkTransform(0, DEFAULT_UNIT, DEFAULT_MAX_SCALE)}
                >
                  {WORDMARK_GLYPHS.map((glyph, index) => (
                    <path key={index} d={glyph.d} transform={`translate(${glyph.x} ${glyph.y})`} />
                  ))}
                </g>
              </motion.g>
            </svg>
          </mask>
        </defs>
        <rect width="100%" height="100%" fill={NAVY} mask={`url(#${maskId})`} />
      </svg>
    </motion.div>
  );
};

export default IntroExperience;
