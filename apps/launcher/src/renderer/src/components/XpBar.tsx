import type { CSSProperties } from 'react';

const SEGMENTS = 20;

/** Progress as an XP bar. Without a percentage, three lit segments travel along it instead. */
export default function XpBar({ label, percent }: { label: string; percent: number | null }) {
  const lit = percent === null ? 0 : Math.floor((percent / 100) * SEGMENTS);
  return (
    <div className="xp">
      <div className="xp-text">
        <span className="cut">{label}</span>
        {percent !== null && <span>{percent}%</span>}
      </div>
      <div className={`xp-bar ${percent === null ? 'unmeasured' : ''}`} role="progressbar" aria-label={label} aria-valuemin={0} aria-valuemax={100} aria-valuenow={percent ?? undefined}>
        {Array.from({ length: SEGMENTS }, (_, i) => (
          <i key={i} className={i < lit ? 'lit' : ''} style={{ '--i': i } as CSSProperties} />
        ))}
      </div>
    </div>
  );
}
