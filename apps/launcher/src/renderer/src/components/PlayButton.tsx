interface PlayButtonProps {
  label: string;
  disabled?: boolean;
  /** Something is under way: stone instead of the accent colour. */
  busy?: boolean;
  onClick: () => void;
}

export default function PlayButton({ label, disabled, busy, onClick }: PlayButtonProps) {
  return (
    // Play turns into Cancel under the pointer, so the second half of a double-click must not count.
    <button type="button" className={`btn play-btn ${busy ? '' : 'primary'}`} disabled={disabled} onClick={(e) => e.detail < 2 && onClick()}>
      {label}
    </button>
  );
}
