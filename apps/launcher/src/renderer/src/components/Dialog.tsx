import { useEffect, useRef, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import Icon from './Icon';

interface DialogProps {
  /** The dialog's accessible name. */
  label: string;
  title: ReactNode;
  subtitle?: ReactNode;
  width?: number;
  /** Something is being changed: the dialog can't be closed meanwhile. */
  busy?: boolean;
  className?: string;
  /** Buttons at the bottom, main action last. */
  actions?: ReactNode;
  onClose: () => void;
  children: ReactNode;
}

export default function Dialog({ label, title, subtitle, width = 560, busy, className, actions, onClose, children }: DialogProps) {
  const shade = useRef<HTMLDivElement>(null);
  const box = useRef<HTMLDivElement>(null);
  const close = useRef(onClose);
  close.current = busy ? () => {} : onClose;

  useEffect(() => {
    const before = document.activeElement as HTMLElement | null;
    // The screen behind can't be reached with Tab or by a screen reader while the dialog is open.
    const behind = [...shade.current!.parentElement!.children].filter((el) => el !== shade.current && !el.hasAttribute('inert'));
    behind.forEach((el) => el.setAttribute('inert', ''));
    box.current!.focus();
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && close.current();
    window.addEventListener('keydown', onKey);
    return () => {
      window.removeEventListener('keydown', onKey);
      behind.forEach((el) => el.removeAttribute('inert'));
      before?.focus();
    };
  }, []);

  // Inside .app, so that the accent colour applies.
  return createPortal(
    <div className="dialog-shade" ref={shade} onMouseDown={(e) => e.target === e.currentTarget && close.current()}>
      <div className={`dialog panel-face ${className ?? ''}`} ref={box} style={{ width }} role="dialog" aria-modal="true" aria-label={label} tabIndex={-1}>
        <div className="dialog-head">
          <div className="grow">
            <h2>{title}</h2>
            {subtitle && <div className="dialog-subtitle muted">{subtitle}</div>}
          </div>
          <button type="button" className="icon-btn" aria-label="Close" disabled={busy} onClick={onClose}>
            <Icon name="close" />
          </button>
        </div>
        <div className="dialog-body">{children}</div>
        {actions && <div className="plan-actions">{actions}</div>}
      </div>
    </div>,
    document.querySelector('.app')!,
  );
}
