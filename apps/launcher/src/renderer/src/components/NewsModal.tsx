import { useEffect, useState } from 'react';
import type { NewsArticle } from '@sleepynes/shared';
import { api, cleanError } from '../api';
import Dialog from './Dialog';
import Notice from './Notice';

export const formatDate = (iso: string) => {
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? '' : d.toLocaleDateString(undefined, { year: 'numeric', month: 'short', day: 'numeric' });
};

// Patch notes arrive from the main process as plain text blocks; nothing here renders remote HTML.
export default function NewsModal({ id, onClose }: { id: string; onClose: () => void }) {
  const [article, setArticle] = useState<NewsArticle | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    api.getNewsArticle(id).then(setArticle, (e) => setError(cleanError(e)));
  }, [id]);

  return (
    <Dialog
      label="Patch notes"
      title={article?.title ?? (error ? 'Patch notes' : 'Loading…')}
      subtitle={['Minecraft patch notes from Mojang', article && formatDate(article.date)].filter(Boolean).join(', ')}
      width={640}
      onClose={onClose}
    >
      {error && <Notice kind="error">{error}</Notice>}
      {article?.image && <img className="news-hero" src={article.image} alt="" />}
      <div className="news-body">
        {article?.blocks.map((b, i) =>
          b.kind === 'h' ? (
            <h3 key={i}>{b.text}</h3>
          ) : b.kind === 'li' ? (
            <p key={i} className="news-li">
              {b.text}
            </p>
          ) : (
            <p key={i}>{b.text}</p>
          ),
        )}
      </div>
    </Dialog>
  );
}
