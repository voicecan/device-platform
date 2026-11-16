import { useEffect, useRef, useState, type ReactNode } from 'react';
import { api, errorMessage } from './api.js';
import { ApiError } from './api-error.js';
import { displayDemoName } from './resource-labels.js';
import { LocalizedDateInput } from './localized-date-input.js';
import { errorCopy, type Locale } from './i18n.js';
import { canReadDurationFromHeader, reportedDuration, useRecordingDurations } from './recording-duration.js';
import { canReadRecording, formatRecordingDuration, formatRecordingSize, playableFormat, recordingStatus, recordingStatusLabel, recordingTitle, type RecordingEntry, type RecordingPage, type RecordingStatus } from './recording-entry.js';
import { RecordingFileDialog, type FileDialogView } from './recording-file-dialog.js';
import { RecordingPlayer, useRecordingPlayer } from './recording-player.js';
import { initialRecordingFilters, readRecordingFilters, recordingListPath, recordingPageSize, recordingWorkspaceLink, writeRecordingFilters, type RecordingFilters } from './recording-query.js';
import { formatIsoTimestamp, formatSessionTimestamp, isoTimestampTitle, sessionTimestamp, sessionTimestampTitle } from './recording-timestamp.js';
import { Button, Field, Icon, IconButton, Select, Toast, type Translate } from './ui.js';

type DeviceChoice = { id: string; display_name: string | null; sn: string };
const statuses: readonly RecordingStatus[] = ['pending', 'syncing', 'synced', 'failed'];
const statusNotes: Record<string, string> = {
  pending: 'Available after synchronization.',
  syncing: 'Receiving the recording.',
  failed: 'The recording could not be synchronized.',
  identity_conflict: 'The device holds a different copy of this recording.',
};

function RecordingFilterBar({ filters, setFilters, devices, scoped, locale, t }: {
  filters: RecordingFilters; setFilters: (filters: RecordingFilters) => void; devices: DeviceChoice[]; scoped: boolean; locale: Locale; t: Translate;
}) {
  const change = (key: keyof RecordingFilters, value: string) => setFilters({ ...filters, [key]: value });
  const deviceOptions = devices.map((device) => ({
    value: device.id,
    label: displayDemoName(device.id, device.display_name || device.sn, t),
    description: device.display_name ? device.sn : undefined,
  }));
  if (filters.device && !devices.some((device) => device.id === filters.device)) {
    deviceOptions.unshift({ value: filters.device, label: t('Selected device'), description: undefined });
  }
  return <div className={scoped ? 'recording-filter-bar is-device-scoped' : 'recording-filter-bar'}>
    <label className="field recording-filter-search" htmlFor="recording-search">
      <span className="field-label">{t('Search recordings')}</span>
      <span className="recording-search-control">
        <Icon name="search" size={15}/>
        <input id="recording-search" type="search" value={filters.search} onChange={(event) => change('search', event.currentTarget.value)}
          placeholder={t(scoped ? 'Recording ID or session' : 'Device, serial number or recording ID')} maxLength={128}/>
      </span>
    </label>
    <fieldset className="recording-date-filter">
      <legend>{t('Recording date range')}</legend>
      <LocalizedDateInput id="recording-after" ariaLabel={t('Start date')} placeholder={t('Start date')} value={filters.after} onChange={(v) => change('after', v)} locale={locale} t={t}/>
      <span aria-hidden="true">—</span>
      <LocalizedDateInput id="recording-before" ariaLabel={t('End date')} placeholder={t('End date')} value={filters.before} onChange={(v) => change('before', v)} locale={locale} t={t}/>
    </fieldset>
    {!scoped ? <Field id="recording-device" label={t('Source device')}>
      <Select id="recording-device" ariaLabel={t('Source device')} value={filters.device} onChange={(v) => change('device', v)} searchable
        options={[{ value: '', label: t('All devices') }, ...deviceOptions]}/>
    </Field> : null}
    <Field id="recording-status" label={t('Sync status')} value={filters.status} onChange={(v) => change('status', v)}
      options={[{ value: '', label: t('All statuses') }, ...statuses.map((value) => ({ value, label: t(recordingStatusLabel(value)) }))]}/>
    <div className="recording-filter-sort">
      <Field id="recording-sort" label={t('Sort recordings')} value={filters.sort} onChange={(value) => change('sort', value)}
        options={[
          { value: 'recorded_desc', label: t('Recording time · Newest') },
          { value: 'recorded_asc', label: t('Recording time · Oldest') },
          { value: 'received_desc', label: t('Server received · Newest') },
          { value: 'duration_desc', label: t('Duration · Longest first') },
          { value: 'duration_asc', label: t('Duration · Shortest first') },
        ]}/>
    </div>
  </div>;
}

export function RecordingLibrary({ t, canSync = true, locale, deviceId, actions, syncToggle, refreshVersion, onDelete, onSyncSelected, selectionDisabled }: {
  t: Translate; canSync?: boolean; locale: Locale; deviceId?: string; actions?: ReactNode; syncToggle?: ReactNode;
  refreshVersion?: string; onDelete?: ((file: RecordingEntry) => void) | undefined;
  onSyncSelected?: ((ids: string[]) => Promise<void>) | undefined; selectionDisabled?: boolean;
}) {
  const [filters, setFilters] = useState(() => {
    const initial = readRecordingFilters(new URLSearchParams(location.search));
    return deviceId ? { ...initial, device: deviceId } : initial;
  });
  const [query, setQuery] = useState(filters);
  const [cursors, setCursors] = useState(['']);
  const [page, setPage] = useState(0);
  const [refresh, setRefresh] = useState(0);
  const [data, setData] = useState<RecordingPage>();
  const hasLoaded = useRef(false);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [devices, setDevices] = useState<DeviceChoice[]>([]);
  const [deviceError, setDeviceError] = useState('');
  const [retrying, setRetrying] = useState('');
  const [selection, setSelection] = useState<Set<string>>(() => new Set());
  const [submittingSelection, setSubmittingSelection] = useState(false);
  const [notice, setNotice] = useState('');
  const [actionError, setActionError] = useState('');
  const [dialog, setDialog] = useState<{ file: RecordingEntry; view: FileDialogView }>();
  const [showFilters, setShowFilters] = useState(false);
  const player = useRecordingPlayer();
  const invalidDates = Boolean(filters.after && filters.before && filters.after > filters.before);
  const filtered = Boolean((!deviceId && filters.device) || filters.status || filters.after || filters.before || filters.search.trim());
  const cursor = cursors[page] ?? '';
  const loadingResults = loading || query !== filters;
  const durations = useRecordingDurations(invalidDates ? undefined : data?.items);

  useEffect(() => {
    if (!data) return;
    setSelection((previous) => {
      const noLongerPending = data.items.filter((file) => file.status !== 'pending' && previous.has(file.id));
      if (!noLongerPending.length) return previous;
      const next = new Set(previous);
      for (const file of noLongerPending) next.delete(file.id);
      return next;
    });
  }, [data]);

  useEffect(() => {
    if (deviceId) return;
    const controller = new AbortController();
    void api<DeviceChoice[]>('/devices', { signal: controller.signal }).then((value) => setDevices(value), (cause) => {
      if (!controller.signal.aborted) setDeviceError(errorMessage(cause));
    });
    return () => controller.abort();
  }, [deviceId]);

  useEffect(() => {
    const id = new URLSearchParams(location.search).get('analyze_recording');
    if (!id) return;
    const controller = new AbortController();
    void api<RecordingEntry>('/files/' + encodeURIComponent(id), { signal: controller.signal }).then((file) => {
      if (controller.signal.aborted) return;
      if (canReadRecording(file) && (!deviceId || file.device_id === deviceId)) setDialog({ file, view: 'analysis' });
      else setActionError('This recording is no longer available for analysis.');
    }, (cause) => {
      if (!controller.signal.aborted) setActionError(errorMessage(cause));
    });
    return () => controller.abort();
  }, [deviceId]);

  useEffect(() => {
    if (filters === query || invalidDates) return;
    const timer = setTimeout(() => {
      setQuery(filters);
      hasLoaded.current = false;
      setCursors(['']);
      setPage(0);
    }, 250);
    return () => clearTimeout(timer);
  }, [filters, query, invalidDates]);

  useEffect(() => {
    if (invalidDates) { setLoading(false); return; }
    const controller = new AbortController();
    // A refresh triggered by a finished upload must not blank the table: only the
    // first load shows the placeholder.
    if (!hasLoaded.current) setLoading(true);
    setError('');
    void api<RecordingPage>(recordingListPath({ ...query, device: deviceId ?? query.device, cursor }), { signal: controller.signal }).then((result) => {
      if (!controller.signal.aborted) { setData(result); hasLoaded.current = true; }
    }, (cause) => {
      if (controller.signal.aborted) return;
      if (cursor && cause instanceof ApiError && cause.code === 'CURSOR_EXPIRED') {
        setCursors(['']);
        setPage(0);
      } else setError(errorMessage(cause));
    }).finally(() => {
      if (!controller.signal.aborted) setLoading(false);
    });
    return () => controller.abort();
  }, [query, cursor, refresh, refreshVersion, invalidDates, deviceId]);

  const hasSyncWork = data?.items.some((file) => file.status === 'pending' || file.status === 'syncing') ?? false;
  useEffect(() => {
    if (!hasSyncWork) return;
    const timer = setInterval(() => {
      if (document.visibilityState === 'visible') setRefresh((value) => value + 1);
    }, 15000);
    return () => clearInterval(timer);
  }, [hasSyncWork]);

  const playingId = player.recording?.id;
  useEffect(() => {
    if (!playingId) return;
    const controller = new AbortController();
    const stop = () => {
      if (controller.signal.aborted) return;
      player.close(playingId);
      setActionError('This recording is no longer available.');
    };
    const checkAccess = () => {
      if (document.visibilityState !== 'visible') return;
      void api<RecordingEntry>('/files/' + encodeURIComponent(playingId), { signal: controller.signal }).then((file) => {
        if (!canReadRecording(file)) stop();
      }, (cause) => {
        if (cause instanceof ApiError && [401, 403, 404].includes(cause.status)) stop();
      });
    };
    const timer = setInterval(checkAccess, 30000);
    document.addEventListener('visibilitychange', checkAccess);
    return () => {
      controller.abort();
      clearInterval(timer);
      document.removeEventListener('visibilitychange', checkAccess);
    };
  }, [playingId]);

  function changeFilters(next: RecordingFilters) {
    setFilters(deviceId ? { ...next, device: deviceId } : next);
    const url = new URL(location.href);
    writeRecordingFilters(url.searchParams, deviceId ? { ...next, device: '' } : next);
    history.replaceState(history.state, '', url);
  }

  function closeDialog() {
    setDialog(undefined);
    const url = new URL(location.href);
    if (url.searchParams.has('analyze_recording')) {
      url.searchParams.delete('analyze_recording');
      history.replaceState(history.state, '', url);
    }
  }

  async function retrySync(id: string) {
    setRetrying(id);
    setNotice('');
    setActionError('');
    try {
      await api(`/recordings/${encodeURIComponent(id)}/retry`, {
        method: 'POST',
        body: JSON.stringify({ reason: 'Administrator retried recording synchronization from the recording library' }),
      });
      setNotice('Recording retry requested.');
      setRefresh((value) => value + 1);
    } catch (cause) {
      setActionError(errorMessage(cause));
    } finally {
      setRetrying('');
    }
  }

  function toggleSelection(id: string) {
    setSelection((previous) => {
      const next = new Set(previous);
      if (next.has(id)) next.delete(id);
      else if (next.size < 500) next.add(id);
      return next;
    });
  }

  async function syncSelection() {
    if (!onSyncSelected || selectionDisabled || submittingSelection || !selection.size) return;
    setSubmittingSelection(true);
    setNotice('');
    setActionError('');
    try {
      await onSyncSelected([...selection]);
      setSelection(new Set());
      setNotice('Selected recordings queued for synchronization.');
      setRefresh((value) => value + 1);
    } catch (cause) {
      setActionError(errorMessage(cause));
      setRefresh((value) => value + 1);
    } finally {
      setSubmittingSelection(false);
    }
  }

  function deviceLabel(file: RecordingEntry) {
    const known = devices.find((device) => device.id === file.device_id);
    return displayDemoName(file.device_id, file.device_name || file.device_sn || known?.display_name || known?.sn || t('Unknown device'), t);
  }

  function durationFor(file: RecordingEntry) {
    return reportedDuration(file) ?? (canReadRecording(file)
      ? durations.get(file.id) ?? (playingId === file.id ? player.state.duration * 1000 : undefined)
      : undefined);
  }

  const showDuration = data?.items.some((file) => durationFor(file) || canReadDurationFromHeader(file));
  // Filters narrow the list to what the operator can act on, so selection only
  // applies while the filter bar is active; otherwise the whole inventory syncs.
  const selectable = Boolean(onSyncSelected) && (filtered || !actions);
  const pagination = !invalidDates && data?.items.length && (data.total_count > recordingPageSize || page > 0)
    ? <nav className="recording-pagination" aria-label={t('Pagination')}>
        <Button type="button" readOnlySafe kind="ghost" className="recording-previous-page" aria-label={t('Previous')} title={t('Previous')}
          disabled={!page || loadingResults} onClick={() => setPage((value) => value - 1)}><Icon name="arrow" size={16}/></Button>
        <span>{t('Page {page} of {total}', { page: page + 1, total: Math.max(page + 1, Math.ceil(data.total_count / recordingPageSize)) })}</span>
        <Button type="button" readOnlySafe kind="ghost" aria-label={t('Next')} title={t('Next')} disabled={!data.next_cursor || loadingResults}
          onClick={() => {
            const nextCursor = data.next_cursor;
            if (!nextCursor) return;
            setCursors((value) => [...value.slice(0, page + 1), nextCursor]);
            setPage((value) => value + 1);
          }}><Icon name="arrow" size={16}/></Button>
      </nav>
    : null;

  return <div className="recording-workspace">
    <header className="recording-page-heading">
      {deviceId ? <h3>{t('Recording files')}</h3> : <h1>{t('Recording files')}</h1>}
      <div className="recording-page-actions">
        {syncToggle}
        {selectable ? <>
          {selection.size > 0 ? <><span className="hint" role="status">{t('{count} selected', { count: selection.size })}</span>
            <Button type="button" kind="ghost" disabled={submittingSelection} onClick={() => setSelection(new Set())}>{t('Clear selection')}</Button></> : null}
          <Button type="button" disabled={selectionDisabled || submittingSelection || selection.size === 0}
            onClick={() => void syncSelection()}>{t(submittingSelection ? 'Requesting…' : 'Sync selected')}</Button>
        </> : actions}
        <Button type="button" readOnlySafe kind="secondary" icon="refresh" disabled={loadingResults && !error && !invalidDates}
          onClick={() => setRefresh((value) => value + 1)}>{t('Refresh')}</Button>
      </div>
    </header>
    <section className="content-card recording-library" aria-label={t('Recording list')} aria-busy={loadingResults && !invalidDates}>
      <Button type="button" readOnlySafe kind="secondary" className="recording-filter-toggle"
        aria-expanded={showFilters} aria-controls="recording-filter-panel" onClick={() => setShowFilters((value) => !value)}>
        {t(showFilters ? 'Hide filters' : filtered ? 'Filters applied' : 'Filters')}
      </Button>
      <div id="recording-filter-panel" className={showFilters ? 'recording-filter-panel is-expanded' : 'recording-filter-panel'}>
        <RecordingFilterBar filters={filters} setFilters={changeFilters} devices={devices} scoped={Boolean(deviceId)} locale={locale} t={t}/>
      </div>
      {deviceError ? <p className="hint">{t(errorCopy(deviceError, 'Could not load the device filter.'))}</p> : null}
      <div className="recording-results-bar">
        {filtered ? <Button type="button" readOnlySafe kind="ghost" onClick={() => changeFilters({ ...initialRecordingFilters, sort: filters.sort })}>{t('Clear filters')}</Button> : null}
        <div className="recording-results-summary">
          <span role="status">{loadingResults && !invalidDates ? t(data ? 'Updating recordings…' : 'Loading recordings…') : data ? t('{count} recordings', { count: data.total_count }) : ''}</span>
          {pagination}
        </div>
      </div>
      {invalidDates ? <p role="alert" className="inline-alert inline-alert-error">{t('End date must be on or after start date.')}</p> : null}
      {error ? <div role="alert" className="inline-alert inline-alert-error">{t(errorCopy(error))} <Button type="button" readOnlySafe kind="secondary" onClick={() => setRefresh((value) => value + 1)}>{t('Try again')}</Button></div> : null}
      {actionError ? <Toast message={t(errorCopy(actionError))} tone="error" onDismiss={() => setActionError('')}/>
        : notice ? <Toast message={t(notice)} tone="success" onDismiss={() => setNotice('')}/> : null}
      {!invalidDates && data?.items.length ? <>
        <div className="fleet-table-wrap">
          <table className={`data-table recording-table${deviceId ? ' is-device-scoped' : ''}`}>
            {deviceId ? <colgroup><col className="recording-col-session"/><col className="recording-col-time"/><col className="recording-col-time"/><col className="recording-col-size"/><col className="recording-col-duration"/><col className="recording-col-status"/><col className="recording-col-actions"/></colgroup> : null}
            <thead><tr>{(deviceId
              ? ['Session', 'Created time', 'Synced time', 'Size', 'Duration', 'Status', 'Actions']
              : ['Recording file', ...(showDuration ? ['Duration'] : []), 'Format and size', ...(!deviceId ? ['Source device'] : []), 'Sync status', 'Actions']).map((name) => <th key={name} scope="col">{t(name)}</th>)}</tr></thead>
            <tbody>{data.items.map((file) => {
              const format = playableFormat(file);
              const available = canReadRecording(file);
              const stamp = sessionTimestamp(file.session_id);
              const title = recordingTitle(file, locale, t);
              const duplicate = stamp && data.items.some((other) => other.id !== file.id && sessionTimestamp(other.session_id)?.iso === stamp.iso);
              const active = playingId === file.id && (player.state.playing || player.state.loading);
              const duration = durationFor(file);
              const open = (view: FileDialogView) => setDialog({ file, view });
              return <tr key={file.id} className={playingId === file.id ? 'recording-row-selected' : undefined}>
                {deviceId ? <>
                <td data-label={t('Session')} className="recording-session-cell">
                  <div className="recording-select-row">
                  {selectable && file.status === 'pending' ? <input type="checkbox"
                    aria-label={t('Select recording {recording}', { recording: title })}
                    checked={selection.has(file.id)} disabled={submittingSelection || (!selection.has(file.id) && selection.size >= 500)}
                    onChange={() => toggleSelection(file.id)}/> : null}
                  <button type="button" className="recording-session" title={t('Open recording details')} onClick={() => open('details')}>{String(file.session_id)}</button>
                  </div>
                  {duplicate ? <small className="recording-reference">#{file.id.slice(-8)}</small> : null}
                </td>
                <td data-label={t('Created time')} className="recording-timestamp-cell"><time dateTime={stamp?.iso} title={sessionTimestampTitle(file.session_id, locale)}>{formatSessionTimestamp(file.session_id, locale)}</time></td>
                <td data-label={t('Synced time')} className="recording-timestamp-cell"><time dateTime={file.synced_at ?? undefined} title={isoTimestampTitle(file.synced_at, locale)}>{formatIsoTimestamp(file.synced_at, locale)}</time></td>
                <td data-label={t('Size')} className="recording-numeric">{formatRecordingSize(file.actual_size ?? file.expected_size)}</td>
                <td data-label={t('Duration')} className="recording-numeric">
                  {formatRecordingDuration(duration)}
                </td>
                <td data-label={t('Status')}>
                  <span className={`status-pill status-${recordingStatus(file.status)}`} title={statusNotes[file.status] ? t(statusNotes[file.status]!) : undefined}>{t(recordingStatusLabel(recordingStatus(file.status)))}</span>
                </td>
                <td data-label={t('Actions')} className="recording-actions-cell">
                  {available ? <div className="recording-row-actions">
                    {format ? <IconButton size={15} icon={active ? 'pause' : 'play'} label={t(active ? 'Pause' : 'Play')} readOnlySafe onClick={() => player.play({ id: file.id, format, label: title })}/> : null}
                    <IconButton size={15} icon="download" label={t('Download')} readOnlySafe onClick={() => open('download')}/>
                    <IconButton size={15} icon="pulse" label={t('Analyze')} onClick={() => open('analysis')}/>
                    {onDelete ? <IconButton size={15} icon="trash" label={t('Delete')} danger onClick={() => onDelete(file)}/> : null}
                  </div> : file.status === 'failed' && canSync
                    ? <IconButton size={15} icon="refresh" label={t('Retry sync')} disabled={Boolean(retrying)} onClick={() => void retrySync(file.id)}/>
                    : <span className="recording-action-note" title={t(statusNotes[file.status] ?? 'This recording is no longer available.')}>—</span>}
                </td>
                </> : <>
                <td data-label={t('Recording file')} className="recording-file-cell">
                  <div className="recording-select-row">
                  {selectable && file.status === 'pending' ? <input type="checkbox"
                    aria-label={t('Select recording {recording}', { recording: title })}
                    checked={selection.has(file.id)} disabled={submittingSelection || (!selection.has(file.id) && selection.size >= 500)}
                    onChange={() => toggleSelection(file.id)}/> : null}
                  <button type="button" className="recording-file-title" onClick={() => open('details')}>
                    <Icon name="file" size={17}/><time dateTime={stamp?.iso} title={sessionTimestampTitle(file.session_id, locale)}>{title}</time>
                  </button>
                  </div>
                  {duplicate ? <small className="recording-reference">#{file.id.slice(-8)}</small> : null}
                </td>
                {showDuration ? <td data-label={t('Duration')} className="recording-numeric">
                  {formatRecordingDuration(duration)}
                </td> : null}
                <td data-label={t('Format and size')}>
                  <span className="recording-format">{file.media?.container?.toUpperCase() || (format ? format.toUpperCase() : t('Format unknown'))}</span>
                  <small className="recording-reference">{file.actual_size === null
                    ? t('Estimated {size}', { size: formatRecordingSize(file.expected_size) })
                    : formatRecordingSize(file.actual_size)}</small>
                </td>
                {!deviceId ? <td data-label={t('Source device')} className="recording-source-cell">{deviceLabel(file)}</td> : null}
                <td data-label={t('Sync status')}>
                  <span className={`status-pill status-${recordingStatus(file.status)}`} title={statusNotes[file.status] ? t(statusNotes[file.status]!) : undefined}>{t(recordingStatusLabel(recordingStatus(file.status)))}</span>
                </td>
                <td data-label={t('Actions')}>
                  {available ? <div className="recording-row-actions">
                    {format ? <Button type="button" readOnlySafe kind="secondary" icon={active ? 'pause' : 'play'} onClick={() => player.play({ id: file.id, format, label: title })}>{t(active ? 'Pause' : 'Play')}</Button> : null}
                    <Button type="button" readOnlySafe kind="ghost" onClick={() => open('download')}>{t('Download')} <span aria-hidden="true">▾</span></Button>
                    <Button type="button" readOnlySafe kind="ghost" onClick={() => open('analysis')}>{t('Analyze')}</Button>
                    {onDelete ? <Button type="button" kind="ghost" icon="trash" onClick={() => onDelete(file)}>{t('Delete')}</Button> : null}
                    {!format ? <small className="recording-action-note">{t('Preview unavailable for this format.')}</small> : null}
                  </div> : file.status === 'failed' && canSync ?
                    <Button type="button" kind="secondary" disabled={Boolean(retrying)} onClick={() => void retrySync(file.id)}>{t(retrying === file.id ? 'Retrying…' : 'Retry sync')}</Button> :
                    <span className="recording-action-note">{t(statusNotes[file.status] ?? 'This recording is no longer available.')}</span>}
                </td>
                </>}
              </tr>;
            })}</tbody>
          </table>
        </div>
        {pagination ? <div className="recording-results-bar recording-results-footer">{pagination}</div> : null}
      </> : !invalidDates && !loadingResults && !error ? <div className="empty-state recording-empty">
        <Icon name="file" size={22}/>
        <h3>{t(filtered ? 'No recordings match these filters' : 'No recordings yet')}</h3>
        <p>{t(filtered ? 'Try a different date range or clear the filters.' : 'Record on a connected device. The file will appear here after it is discovered.')}</p>
        {filtered ? <Button type="button" readOnlySafe kind="secondary" onClick={() => changeFilters(initialRecordingFilters)}>{t('Clear filters')}</Button> : null}
      </div> : null}
    </section>
    <RecordingPlayer player={player} t={t}/>
    {dialog ? <RecordingFileDialog key={dialog.file.id + ':' + dialog.view} file={dialog.file} view={dialog.view} locale={locale} t={t} device={deviceLabel(dialog.file)}
      duration={durationFor(dialog.file)}
      connectHref={recordingWorkspaceLink('open-platform', { ...filters, device: dialog.file.device_id }, dialog.file.id)} close={closeDialog}/> : null}
  </div>;
}
