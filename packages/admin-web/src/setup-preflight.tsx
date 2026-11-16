import { errorCopy } from './i18n.js';
import { useEffect, useState } from 'react';
import { api, errorMessage } from './api.js';
import { Button, type Translate } from './ui.js';
type Storage = { capacity: { total: number; available: number; usedRatio: number } | null; stop_ratio: number };

export function useRecordingStorageCheck(enabled: boolean) {
  const [storage, setStorage] = useState<Storage>();
  const [error, setError] = useState('');
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    if (!enabled) return;
    const controller = new AbortController();
    const load = async (): Promise<void> => {
      try {
        const value = await api<Storage>('/admin/storage', { signal: controller.signal });
        if (!controller.signal.aborted) { setStorage(value); setError(''); }
      } catch (cause) {
        if (!controller.signal.aborted) { setStorage(undefined); setError(errorMessage(cause)); }
      }
    };
    void load();
    const timer = globalThis.setInterval(() => void load(), 15_000);
    return () => { controller.abort(); globalThis.clearInterval(timer); };
  }, [attempt, enabled]);

  const capacity = storage?.capacity;
  const blocked = enabled && storage && capacity && capacity.usedRatio >= storage.stop_ratio
    ? { capacity, stopRatio: storage.stop_ratio } : undefined;
  return { blocked, error, retry: () => setAttempt((value) => value + 1) };
}

export function RecordingStorageNotice({ blocked, t, detail }: {
  blocked: { capacity: NonNullable<Storage['capacity']>; stopRatio: number }; t: Translate; detail: string;
}) {
  return <div className="inline-alert inline-alert-error setup-preflight" role="alert">
    <strong>{t('Recording upload is blocked by disk protection')}</strong>
    <p>{t('Disk used: {used}%. Stop threshold: {limit}%. Free space: {free} GB.', {
      used: (blocked.capacity.usedRatio * 100).toFixed(1), limit: Number((blocked.stopRatio * 100).toFixed(1)), free: (blocked.capacity.available / 1_000_000_000).toFixed(1),
    })}</p>
    <p>{t(detail)}</p>
    <a href="/admin?view=storage">{t('Review storage settings')}</a>
  </div>;
}

export function SetupPreflight({ t }: { t: Translate }) {
  const { blocked, error, retry } = useRecordingStorageCheck(true);
  if (error) return <div className="inline-alert inline-alert-error" role="alert"><strong>{t('Could not check recording storage')}</strong><p>{t(errorCopy(error))}</p><Button kind="secondary" onClick={retry}>{t('Try again')}</Button></div>;
  return blocked ? <RecordingStorageNotice blocked={blocked} t={t} detail="Device connection and MCP setup can continue, but recordings cannot upload until storage is available. Free space or review storage protection in Settings."/> : null;
}
