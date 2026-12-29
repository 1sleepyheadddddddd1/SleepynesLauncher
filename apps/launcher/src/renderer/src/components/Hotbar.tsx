import type { HotbarSlot } from '../home/hotbar';
import Picture from './Picture';

const nameOf = (slot: HotbarSlot) => (slot.kind === 'mod' ? slot.name : slot.kind === 'more' ? `${slot.count} more mods` : 'Empty slot');

/** Nine slots with the mods that are on. Every slot opens the Mods screen. */
export default function Hotbar({ slots, onOpen }: { slots: HotbarSlot[]; onOpen: () => void }) {
  return (
    <div className="hotbar" role="group" aria-label="Mods in this profile">
      {slots.map((slot, i) => (
        <button key={i} type="button" title={nameOf(slot)} aria-label={nameOf(slot)} onClick={onOpen}>
          {slot.kind === 'mod' && <Picture src={slot.icon} name={slot.name} />}
          {slot.kind === 'more' && <span className="more">+{slot.count}</span>}
        </button>
      ))}
    </div>
  );
}
