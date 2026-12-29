import { useState } from 'react';

/** What a slot holds: a picture, or the first letter of the name when there is none or it doesn't load. */
export default function Picture({ src, name }: { src: string | null | undefined; name: string }) {
  const [failed, setFailed] = useState<string | null>(null);
  if (src && failed !== src) return <img src={src} alt="" loading="lazy" onError={() => setFailed(src)} />;
  return <span aria-hidden="true">{[...name][0]?.toUpperCase()}</span>;
}
