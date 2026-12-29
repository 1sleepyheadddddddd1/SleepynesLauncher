import type { ReactNode } from 'react';
import Icon from './Icon';

/** A message across a screen or dialog. `onClose` adds a real close button. */
export default function Notice({ kind, className, role, onClose, children }: { kind: 'error' | 'warn' | 'ok'; className?: string; role?: 'alert' | 'status'; onClose?: () => void; children: ReactNode }) {
  return (
    <div className={`notice banner ${kind} ${className ?? ''}`} role={role}>
      <Icon name={kind === 'ok' ? 'check' : 'warning'} size={18} />
      <div className="notice-text">{children}</div>
      {onClose && (
        <button type="button" className="icon-btn notice-close" aria-label="Close message" onClick={onClose}>
          <Icon name="close" />
        </button>
      )}
    </div>
  );
}
