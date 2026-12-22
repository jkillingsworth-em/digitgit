import { useEffect, useRef } from 'react';

/** Open dialogs, oldest first. Only the last one (the one on top) answers Tab and Escape. */
const openDialogs: HTMLElement[] = [];

const focusableIn = (element: HTMLElement) =>
  Array.from(element.querySelectorAll<HTMLElement>('button:not(:disabled), input:not(:disabled), select:not(:disabled), textarea:not(:disabled), a[href], [tabindex="0"]'))
    .filter(node => node.getClientRects().length > 0);

/** Keep keyboard navigation inside an open dialog and return focus to its trigger.
 *  When dialogs are stacked, only the top one owns the keyboard: a Tab or Escape that
 *  reaches a lower dialog moves focus up to the top one instead of acting on the lower one.
 *  Pass `closeOnEscape: false` for forms that would lose typed work if Escape closed them. */
export function useDialogFocus(open: boolean, onClose: () => void, options: { closeOnEscape?: boolean } = {}) {
  const container = useRef<HTMLDivElement>(null);
  const close = useRef(onClose);
  const closeOnEscape = options.closeOnEscape !== false;
  useEffect(() => { close.current = onClose; }, [onClose]);
  useEffect(() => {
    if (!open || !container.current) return;
    const element = container.current;
    openDialogs.push(element);
    const previous = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    const overflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    (element.querySelector<HTMLElement>('[data-initial-focus]') || focusableIn(element)[0])?.focus();
    const keydown = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' && event.key !== 'Tab') return;
      const top = openDialogs[openDialogs.length - 1];
      if (top && top !== element) {
        // A dialog above this one is open: hand the keyboard to it.
        event.preventDefault();
        event.stopPropagation();
        if (top.isConnected) focusableIn(top)[0]?.focus();
        return;
      }
      if (event.key === 'Escape') {
        event.stopPropagation();
        if (closeOnEscape) { event.preventDefault(); close.current(); }
        return;
      }
      const nodes = focusableIn(element);
      if (!nodes.length) { event.preventDefault(); return; }
      const first = nodes[0];
      const last = nodes[nodes.length - 1];
      if (event.shiftKey && (document.activeElement === first || !element.contains(document.activeElement))) { event.preventDefault(); last.focus(); }
      else if (!event.shiftKey && (document.activeElement === last || !element.contains(document.activeElement))) { event.preventDefault(); first.focus(); }
    };
    element.addEventListener('keydown', keydown);
    return () => {
      element.removeEventListener('keydown', keydown);
      const index = openDialogs.lastIndexOf(element);
      if (index !== -1) openDialogs.splice(index, 1);
      document.body.style.overflow = overflow;
      if (previous?.isConnected) previous.focus();
    };
  }, [open, closeOnEscape]);
  return container;
}
