// Our own small icons on a 16 px grid, so no screen depends on symbols a font may not have.
const PATHS = {
  close: 'M3 2l5 5 5-5 1 1-5 5 5 5-1 1-5-5-5 5-1-1 5-5-5-5z',
  minimize: 'M3 8h10v1.5H3z',
  maximize: 'M3 3h10v10H3zM4.5 4.5v7h7v-7z',
  restore: 'M2 5h9v9H2zM3.5 6.5v6h6v-6zM5 2h9v9h-2V3.5H5z',
  retry: 'M8 3V0l5 4-5 4V5a4 4 0 1 0 4 4h2a6 6 0 1 1-6-6z',
  copy: 'M2 2h9v2H4v7H2zM6 6h8v8H6z',
  star: 'M8 1l2 5h5l-4 3.5L12.500 15 8 11.500 3.500 15 5 9.500 1 6h5z',
  check: 'M2 8l2-2 3 3 6-6 2 2-8 8z',
  warning: 'M7 1h2v9H7zM7 12h2v3H7z',
  previous: 'M11 2v12L5 8z',
  next: 'M5 2v12l6-6z',
} as const;

export default function Icon({ name, size = 16 }: { name: keyof typeof PATHS; size?: number }) {
  return (
    <svg className="icon" width={size} height={size} viewBox="0 0 16 16" aria-hidden="true">
      <path d={PATHS[name]} />
    </svg>
  );
}
