import type { ReactNode } from 'react';

interface SwitchProps {
  checked: boolean;
  onChange: (next: boolean) => void;
  label: string;
  disabled?: boolean;
}

// Accessible toggle: a button with role="switch", so screen readers and tests see its on/off state.
export default function Switch({ checked, onChange, label, disabled }: SwitchProps) {
  return (
    <button type="button" role="switch" aria-checked={checked} aria-label={label} className={`switch ${checked ? 'on' : ''}`} disabled={disabled} onClick={() => onChange(!checked)}>
      <span />
    </button>
  );
}

interface SettingRowProps {
  title: string;
  hint?: ReactNode;
  children: ReactNode;
}

export function SettingRow({ title, hint, children }: SettingRowProps) {
  return (
    <div className="setting-row">
      <div className="setting-text">
        <span>{title}</span>
        {hint && <small className="muted">{hint}</small>}
      </div>
      <div className="setting-control">{children}</div>
    </div>
  );
}
