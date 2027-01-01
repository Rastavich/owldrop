import { useLayoutEffect, useRef, type ReactNode } from 'react';
import Icon from './Icon';

// Shared dialog on the native <dialog>: the browser traps focus, makes the
// page behind it inert and restores focus on close. Escape and a click on the
// backdrop call onClose unless `locked`. An element marked data-autofocus
// gets the initial focus.
export default function Modal({
  title,
  onClose,
  locked = false,
  foot,
  children,
}: {
  title: string;
  onClose: () => void;
  locked?: boolean;
  foot: ReactNode;
  children: ReactNode;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  const mounted = useRef(false);

  useLayoutEffect(() => {
    const d = ref.current!;
    mounted.current = true;
    d.showModal();
    d.querySelector<HTMLElement>('[data-autofocus]')?.focus();
    return () => {
      mounted.current = false;
      d.close();
    };
  }, []);

  return (
    <dialog
      ref={ref}
      className="modal"
      aria-label={title}
      onCancel={(e) => {
        // A file input inside the dialog bubbles its own cancel event.
        if (e.target !== e.currentTarget) return;
        e.preventDefault();
        if (!locked) onClose();
      }}
      onClose={(e) => {
        // Browsers force a dialog shut on a second Escape, cancelled or not.
        const d = e.currentTarget;
        if (e.target !== d || !mounted.current || d.open) return;
        if (locked) d.showModal();
        else onClose();
      }}
      onMouseDown={(e) => {
        if (e.target === e.currentTarget && !locked) onClose();
      }}
    >
      <div className="modal-head">
        <h2 className="ellipsis">{title}</h2>
        <button className="btn quiet sm square" onClick={onClose} disabled={locked} aria-label="Close">
          <Icon name="close" size={16} />
        </button>
      </div>
      <div className="modal-body">{children}</div>
      <div className="modal-foot">{foot}</div>
    </dialog>
  );
}
