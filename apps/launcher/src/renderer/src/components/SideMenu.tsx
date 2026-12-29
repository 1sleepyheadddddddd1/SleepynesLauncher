import type { Tab } from '../App';

interface SideMenuProps {
  /** `live` puts a green square on the item; its text says why. */
  items: { id: Tab; label: string; live?: string }[];
  current: Tab;
  onSelect: (tab: Tab) => void;
}

export default function SideMenu({ items, current, onSelect }: SideMenuProps) {
  return (
    <nav className="nav" aria-label="Main menu">
      {items.map((item) => (
        <button key={item.id} type="button" className={`btn ${item.id === current ? 'primary' : ''}`} aria-current={item.id === current ? 'page' : undefined} onClick={() => onSelect(item.id)}>
          {item.label}
          {item.live && <span className="live-dot" title={item.live} />}
        </button>
      ))}
    </nav>
  );
}
