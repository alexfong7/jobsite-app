import { useEffect, useState } from 'react';
import type { OutboxItem } from '../offline/db';
import { queue } from '../state';
import { Icon } from './ui';

/** Thumbnail of a capture still on this device. Decrypted on demand, for its owner only. */
export function usePendingThumb(id: string) {
  const [url, setUrl] = useState<string | null>(null);
  useEffect(() => {
    let u: string | null = null, live = true;
    void queue.thumb(id).then((b) => { if (b && live) { u = URL.createObjectURL(b); setUrl(u); } });
    return () => { live = false; if (u) URL.revokeObjectURL(u); };
  }, [id]);
  return url;
}

export const statusLabel = (it: OutboxItem) => (it.status === 'uploading' ? 'Uploading' : it.status === 'failed' ? 'Failed' : 'Pending');

export function PendingThumb({ it }: { it: OutboxItem }) {
  const url = usePendingThumb(it.id);
  const label = statusLabel(it);
  return (
    <div className={`thumb pending ${it.status}`} title={it.lastError || label}>
      {url && <img src={url} alt="" />}
      <span className="lb"><Icon n={it.status === 'failed' ? 'alert' : 'upload'} />{label}</span>
      {it.status === 'failed' && <button className="retry" onClick={() => void queue.retry(it.id)}>Retry</button>}
    </div>
  );
}

export function PendingTiny({ it }: { it: OutboxItem }) {
  const url = usePendingThumb(it.id);
  return <span className="thumb tiny">{url && <img src={url} alt="" />}</span>;
}
