interface TabsProps<T extends string> {
  label: string;
  tabs: { id: T; label: string; live?: boolean }[];
  value: T;
  onChange: (id: T) => void;
}

/** Page tabs in the creative inventory's style. Plain buttons; the current one is pressed. */
export default function Tabs<T extends string>({ label, tabs, value, onChange }: TabsProps<T>) {
  return (
    <div className="tab-row" role="group" aria-label={label}>
      {tabs.map((t) => (
        <button key={t.id} type="button" aria-pressed={value === t.id} onClick={() => onChange(t.id)}>
          {t.label}
          {t.live && <span className="live-dot" title="Your server is running" />}
        </button>
      ))}
    </div>
  );
}
