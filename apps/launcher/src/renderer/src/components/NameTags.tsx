import Icon from './Icon';

/** The names a hosted server lets in, each with its own remove button. */
export default function NameTags({ names, onRemove }: { names: string[]; onRemove: (name: string) => void }) {
  if (names.length === 0) return null;
  return (
    <div className="name-tags">
      {names.map((name) => (
        <span key={name} className="name-tag">
          <span className="cut">{name}</span>
          <button type="button" onClick={() => onRemove(name)} aria-label={`Remove ${name}`} title={`Remove ${name}`}>
            <Icon name="close" size={12} />
          </button>
        </span>
      ))}
    </div>
  );
}
