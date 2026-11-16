import { useEffect, useRef, useState } from 'react';
import { errorCopy, type Locale } from './i18n.js';
import { formatRecordingDuration, formatRecordingSize, playableFormat, recordingTitle, type RecordingEntry } from './recording-entry.js';
import { formatIsoTimestamp, formatSessionTimestamp } from './recording-timestamp.js';
import { recordingTask } from './recording-task.js';
import { readMcpConnectionStatus } from './mcp-connection-status.js';
import { saveWave, waveSavePicker } from './recording-export.js';
import { recordingContentPath } from './lc3-stream.js';
import { Button, Icon, type Translate } from './ui.js';

export type FileDialogView = 'details' | 'download' | 'analysis';

export function RecordingFileDialog({ file, view, locale, t, device, duration, connectHref, close }: {
  file: RecordingEntry; view: FileDialogView; locale: Locale; t: Translate; device: string; connectHref: string; close: () => void;
  duration?: number | undefined;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const operation = useRef<AbortController>(null);
  const [progress, setProgress] = useState<number | null>(null);
  const [notice, setNotice] = useState('');
  const [failure, setFailure] = useState('');
  const [manualCopy, setManualCopy] = useState(false);
  const [serverName, setServerName] = useState<string>();
  const title = recordingTitle(file, locale, t);
  const recordedTime = formatSessionTimestamp(file.session_id, locale);
  const size = file.actual_size === null ? t('Estimated {size}', { size: formatRecordingSize(file.expected_size) }) : formatRecordingSize(file.actual_size);
  const format = playableFormat(file);
  const picker = waveSavePicker();
  const task = serverName ? recordingTask({ mode: 'recordings', locale, recordingId: file.id, serverName }) : undefined;

  useEffect(() => {
    const element = dialog.current;
    element?.showModal();
    return () => { element?.close(); operation.current?.abort(); };
  }, []);

  useEffect(() => {
    if (view !== 'analysis') return;
    const controller = new AbortController();
    void readMcpConnectionStatus(controller.signal).then((status) => {
      if (controller.signal.aborted) return;
      const name = status.server_names?.recordings;
      if (name) setServerName(name);
      else setFailure('Could not load the analysis task. Refresh and try again.');
    }, () => {
      if (!controller.signal.aborted) setFailure('Could not load the analysis task. Refresh and try again.');
    });
    return () => controller.abort();
  }, [view]);

  async function convert() {
    if (!picker || operation.current) return;
    const controller = new AbortController();
    operation.current = controller;
    setFailure('');
    setNotice('');
    setProgress(0);
    try {
      const handle = await picker({
        suggestedName: `voicecan-${file.session_id}-${file.id.slice(-8)}.wav`,
        types: [{ description: 'WAV', accept: { 'audio/wav': ['.wav'] } }],
      });
      controller.signal.throwIfAborted();
      await saveWave(file.id, handle, controller.signal, setProgress);
      setNotice('WAV saved.');
    } catch (error) {
      if (controller.signal.aborted || (error instanceof DOMException && error.name === 'AbortError')) setNotice('Conversion canceled.');
      else setFailure(errorCopy(error instanceof Error ? error.message : '', 'Could not convert this recording.'));
    } finally {
      operation.current = null;
      setProgress(null);
    }
  }

  async function copyTask() {
    if (!task) return;
    try {
      await navigator.clipboard.writeText(task);
      setManualCopy(false);
      setFailure('');
      setNotice('Task copied. Paste it into your connected tool.');
    } catch {
      setNotice('');
      setManualCopy(true);
      setFailure('Copy failed. Select and copy the text below.');
    }
  }

  return <dialog ref={dialog} className={view === 'download' ? 'recording-dialog recording-download-dialog' : 'recording-dialog'}
    aria-labelledby="recording-dialog-heading"
    onCancel={(event) => { event.preventDefault(); close(); }}>
    <header className="recording-dialog-header">
      <div>
        <h2 id="recording-dialog-heading">{t(view === 'analysis' ? 'Analyze recording' : view === 'download' ? 'Download recording' : 'Recording details')}</h2>
        {view === 'details' ? null : <p><span>{title}</span> <span className="recording-dialog-separator" aria-hidden="true">·</span> <span>{device}</span></p>}
      </div>
      <button type="button" className="recording-icon-button" aria-label={t('Close')} onClick={close}><Icon name="close"/></button>
    </header>
    {view === 'details' ? <dl className="recording-details">
      <dt>{t('Recording time')}</dt><dd>{recordedTime}</dd>
      <dt>{t('Server received time')}</dt><dd>{formatIsoTimestamp(file.timing?.discovered_at ?? file.created_at, locale)}</dd>
      <dt>{t('Sync completed at')}</dt><dd>{formatIsoTimestamp(file.timing?.synced_at ?? file.synced_at, locale)}</dd>
      <dt>{t('Duration')}</dt>
      <dd>{formatRecordingDuration(duration)}</dd>
      <dt>{t('Format and size')}</dt><dd>{file.media?.container?.toUpperCase() || t('Format unknown')} · {size}</dd>
      <dt>{t('Source device')}</dt><dd><a href={'/admin?view=devices&device=' + encodeURIComponent(file.device_id)}>{device}</a></dd>
      <dt>{t('Recording ID')}</dt><dd><code>{file.id}</code></dd>
      <dt>{t('Session')}</dt><dd>{file.session_id} · {t('Revision')} {file.revision}</dd>
      {file.error_code ? <><dt>{t('Technical details')}</dt><dd><code>{file.error_code}</code></dd></> : null}
    </dl> : null}
    {view === 'download' ? <div className="recording-dialog-body">
      <div className="recording-download-options">
        <div className="recording-option">
          <div className="recording-option-info">
            <span className="recording-option-icon"><Icon name="file"/></span>
            <div><strong>{t('Original file')}</strong><small>{t('Download the file as stored by the device.')}</small></div>
          </div>
          <a className="button button-secondary" href={recordingContentPath(file.id)} download>{t('Download original')}</a>
        </div>
        {format === 'lc3' ? <div className="recording-option">
          <div className="recording-option-info">
            <span className="recording-option-icon"><Icon name="pulse"/></span>
            <div><strong>WAV</strong><small>{t(picker ? 'Save a WAV copy that standard players can open.' : 'Open this page in a browser with local file saving to convert to WAV.')}</small></div>
          </div>
          <Button type="button" readOnlySafe kind="secondary" disabled={!picker || progress !== null} onClick={() => void convert()}>{t('Convert to WAV')}</Button>
        </div> : null}
      </div>
      {progress !== null ? <div className="recording-conversion-progress">
        <progress max={100} value={progress} aria-label={t('WAV conversion progress')}/>
        <span role="status">{t('Converting… {percent}%', { percent: progress })}</span>
        <Button type="button" readOnlySafe kind="ghost" onClick={() => operation.current?.abort()}>{t('Cancel')}</Button>
      </div> : null}
    </div> : null}
    {view === 'analysis' ? <div className="recording-dialog-body">
      <p role="status">{failure ? '' : t(notice || (task ? 'Copy the task and paste it into your connected AI tool.' : 'Preparing analysis task…'))}</p>
      <div className="recording-dialog-actions">
        <Button type="button" readOnlySafe icon="copy" disabled={!task} onClick={() => void copyTask()}>{t('Copy analysis task')}</Button>
        <a className="button button-secondary" href={connectHref}>{t('Set up an AI tool')}</a>
      </div>
      {failure ? <p role="alert" className="inline-alert inline-alert-error recording-analysis-error">{t(failure)}</p> : null}
      {manualCopy && task ? <p className="recording-task-text">{task}</p> : null}
    </div> : null}
    {view !== 'analysis' && notice ? <p role="status" className="recording-dialog-feedback">{t(notice)}</p> : null}
    {view !== 'analysis' && failure ? <p role="alert" className="recording-dialog-feedback inline-alert-error">{t(failure)}</p> : null}
  </dialog>;
}
