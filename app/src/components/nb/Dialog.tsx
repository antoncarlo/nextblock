'use client';

import { useEffect, useRef, type ReactNode } from 'react';

/**
 * The two panels that sit over the page: the centred window and the side sheet. Both are
 * a native dialog opened as a modal, so the browser keeps the focus inside, closes on Esc
 * and returns the focus to whatever opened it. A click on the veil closes it too.
 */
export function NbDialog({
  open,
  onClose,
  variant,
  labelledBy,
  children,
}: {
  open: boolean;
  onClose: () => void;
  variant: 'window' | 'sheet';
  labelledBy: string;
  children: ReactNode;
}) {
  const ref = useRef<HTMLDialogElement>(null);

  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    if (open && !el.open) el.showModal();
    if (!open && el.open) el.close();
  }, [open]);

  return (
    <dialog
      ref={ref}
      className={`nb-dialog nb-dialog--${variant}`}
      aria-labelledby={labelledBy}
      onClose={onClose}
      onClick={(event) => {
        const el = ref.current;
        if (!el || event.target !== el) return;
        const box = el.getBoundingClientRect();
        const inside =
          event.clientX >= box.left && event.clientX <= box.right && event.clientY >= box.top && event.clientY <= box.bottom;
        if (!inside) el.close();
      }}
    >
      {open ? children : null}
    </dialog>
  );
}
