import { useContext, useEffect, useState } from 'react';
import { api } from './api.js';
import { ApiError } from './api-error.js';
import { LocaleContext } from './i18n.js';
import { canReadRecording, playableFormat, recordingTitle, type RecordingEntry, type RecordingPage } from './recording-entry.js';
import { Button, Field, Select, type Translate } from './ui.js';

export const automationOutputs = [
  { value: 'meeting', label: 'Meeting notes' },
  { value: 'summary', label: 'Recording summary' },
  { value: 'study', label: 'Study notes' },
];

type Preview = {
  preview_id: string | null;
  result: { summary: string; moments: { start: number; end: number; note: string }[] } | null;
};

const errorCopy: Record<string, string> = {
  AUTOMATION_RUNNER_UNAVAILABLE: 'Start the recording automation program, then try again.',
  AUTOMATION_SECURE_CONNECTION_REQUIRED: 'Open this page over HTTPS to enter credentials from another computer.',
  AUTOMATION_OPENAI_KEY_REJECTED: 'OpenAI rejected this API Key. Check it and try again.',
  AUTOMATION_TRANSCRIPTION_FAILED: 'OpenAI could not transcribe this recording. Check the transcription model and API access.',
  AUTOMATION_SUMMARY_FAILED: 'OpenAI could not generate a summary. Check the summary model and API access.',
  AUTOMATION_RECORDING_TOO_LONG: 'Choose a recording under one hour to preview.',
  AUTOMATION_RECORDING_UNAVAILABLE: 'This recording is unavailable for preview. Choose another synced recording.',
  AUTOMATION_RECORDING_CHANGED: 'The recording changed. Refresh the list and choose it again.',
  AUTOMATION_INVALID_SETTINGS: 'Check the configuration fields and try again.',
  AUTOMATION_BUSY: 'The automation program is busy. Try again shortly.',
  AUTOMATION_PREVIEW_EXPIRED: 'This preview expired. Run the recording again before sending.',
  AUTOMATION_WHATSAPP_REJECTED: 'WhatsApp rejected the message. Check the sender, template and access token.',
  AUTOMATION_DELIVERY_UNKNOWN: 'Check WhatsApp for this message before trying another delivery.',
  AUTOMATION_SEND_NOT_CONFIRMED: 'Check WhatsApp for this message before trying another delivery.',
  AUTOMATION_ALREADY_SENT: 'This preview has already been sent.',
};

function trialError(error: unknown, fallback: string): string {
  return error instanceof ApiError ? errorCopy[error.code] ?? fallback : fallback;
}

function WhatsAppDelivery({ recordingId, previewId, sending, setSending, t }: {
  recordingId: string; previewId: string; sending: boolean; setSending: (value: boolean) => void; t: Translate;
}) {
  const [recipient, setRecipient] = useState('');
  const [token, setToken] = useState('');
  const [version, setVersion] = useState('');
  const [phoneId, setPhoneId] = useState('');
  const [template, setTemplate] = useState('');
  const [language, setLanguage] = useState('');
  const [sent, setSent] = useState(false);
  const [error, setError] = useState('');
  const validRecipient = /^\+[1-9]\d{7,14}$/.test(recipient.trim());

  async function send() {
    setSending(true);
    setError('');
    try {
      await api('/recording-automation/send', { method: 'POST', body: JSON.stringify({
        recording_id: recordingId, preview_id: previewId, recipient: recipient.trim(), token: token.trim(),
        version: version.trim(), phone_id: phoneId.trim(), template: template.trim(), template_language: language.trim(),
      }) });
      setSent(true);
      setToken('');
    } catch (cause) {
      setError(trialError(cause, 'Check WhatsApp for this message before trying another delivery.'));
    } finally { setSending(false); }
  }

  return <details className="recording-disclosure ai-trial-delivery">
    <summary>{t('Send to WhatsApp')}</summary>
    <form autoComplete="off" onSubmit={(event) => { event.preventDefault(); if (!sending && !sent && validRecipient) void send(); }}>
      <fieldset className="ai-setup-section" disabled={sending || sent}>
        <legend className="sr-only">{t('WhatsApp settings')}</legend>
        <div className="ai-form-grid">
          <Field id="trial-recipient" label={t('WhatsApp recipient')} type="tel" value={recipient} onChange={setRecipient}
            hint={t('Include the country code, for example +15550100200.')} maxLength={16} required/>
          <Field id="trial-whatsapp-token" label={t('WhatsApp Business Token')} type="password" value={token} onChange={setToken} maxLength={4096} required/>
          <Field id="trial-phone-id" label={t('Sender phone number ID')} value={phoneId} onChange={setPhoneId} maxLength={32} required/>
          <Field id="trial-graph-version" label={t('Graph API version')} value={version} onChange={setVersion} maxLength={12} required/>
          <Field id="trial-template" label={t('Approved template name')} value={template} onChange={setTemplate} maxLength={128} required/>
          <Field id="trial-template-language" label={t('Template language code')} value={language} onChange={setLanguage} placeholder="zh_CN" maxLength={10} required/>
        </div>
        <div className="ai-setup-actions">
          <Button type="submit" disabled={!validRecipient || !token.trim() || !version.trim() || !phoneId.trim() || !template.trim() || !language.trim()}>
            {t(sending ? 'Sending…' : 'Confirm and send')}
          </Button>
        </div>
      </fieldset>
      {error ? <p role="alert" className="inline-alert inline-alert-error">{t(error)}</p> : null}
      {sent ? <p role="status">{t('WhatsApp accepted the message for {recipient}.', { recipient: recipient.trim() })}</p> : null}
    </form>
  </details>;
}

export function RecordingAutomationTrial({ t }: { t: Translate }) {
  const locale = useContext(LocaleContext);
  const [recordings, setRecordings] = useState<RecordingEntry[]>([]);
  const [cursor, setCursor] = useState<string | null>(null);
  const [recordingId, setRecordingId] = useState('');
  const [apiKey, setApiKey] = useState('');
  const [transcriptionModel, setTranscriptionModel] = useState('gpt-transcribe');
  const [summaryModel, setSummaryModel] = useState('gpt-5.4-mini');
  const [output, setOutput] = useState('meeting');
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState(false);
  const [running, setRunning] = useState(false);
  const [sending, setSending] = useState(false);
  const [error, setError] = useState('');
  const [preview, setPreview] = useState<Preview>();

  async function loadRecordings(next?: string, signal?: AbortSignal) {
    setLoading(true);
    setLoadError(false);
    try {
      const params = new URLSearchParams({ status: 'synced', limit: '50', sort: 'recorded_desc' });
      if (next) params.set('cursor', next);
      const page = await api<RecordingPage>('/files?' + params, { signal: signal ?? null });
      if (signal?.aborted) return;
      const playable = page.items.filter((file) => canReadRecording(file) && playableFormat(file));
      setRecordings((previous) => next ? [...new Map([...previous, ...playable].map((file) => [file.id, file])).values()] : playable);
      setCursor(page.next_cursor);
    } catch {
      if (!signal?.aborted) setLoadError(true);
    } finally { if (!signal?.aborted) setLoading(false); }
  }

  useEffect(() => {
    const controller = new AbortController();
    void loadRecordings(undefined, controller.signal);
    return () => controller.abort();
  }, []);

  async function runPreview() {
    setError('');
    setPreview(undefined);
    setRunning(true);
    try {
      setPreview(await api<Preview>('/recording-automation/preview', { method: 'POST', body: JSON.stringify({
        recording_id: recordingId, api_key: apiKey.trim(), transcription_model: transcriptionModel.trim(),
        summary_model: summaryModel.trim(), output, language: locale,
      }) }));
    } catch (cause) { setError(trialError(cause, 'Could not preview this recording. Try again.')); }
    finally { setRunning(false); }
  }

  return <>
    <form autoComplete="off" onSubmit={(event) => { event.preventDefault(); if (!running && !sending && recordingId) void runPreview(); }}>
      <fieldset className="ai-setup-section" disabled={running || sending}>
        <legend>{t('Preview one recording')}</legend>
        <Field id="trial-recording" label={t('Synced recording')} required>
          <Select id="trial-recording" ariaLabel={t('Synced recording')} value={recordingId}
            onChange={(value) => { setRecordingId(value); setPreview(undefined); setError(''); }} searchable
            placeholder={t(loading ? 'Loading recordings…' : 'Choose a synced recording')}
            options={recordings.map((file) => ({
              value: file.id, label: recordingTitle(file, locale, t), ...(file.device_name ? { description: file.device_name } : {}),
            }))}/>
        </Field>
        {loadError ? <p role="alert">{t('Could not load recordings.')} <Button type="button" kind="ghost" onClick={() => void loadRecordings(cursor ?? undefined)}>{t('Try again')}</Button></p> : null}
        {!loading && !loadError && !recordings.length && !cursor ? <p>{t('No playable synced recordings.')}</p> : null}
        {cursor ? <Button type="button" kind="ghost" disabled={loading} onClick={() => void loadRecordings(cursor)}>{t('Load more recordings')}</Button> : null}
        <div className="ai-form-grid ai-trial-model-fields">
          <Field id="trial-openai-key" label="OpenAI API Key" type="password" value={apiKey} onChange={setApiKey} maxLength={512}
            hint={t('Use one Key for transcription and summarization.')} required wide/>
          <Field id="trial-transcription" label={t('Transcription model')} value={transcriptionModel} onChange={setTranscriptionModel} maxLength={128} required/>
          <Field id="trial-summary" label={t('Summary model')} value={summaryModel} onChange={setSummaryModel} maxLength={128} required/>
          <Field id="trial-output" label={t('Output')} value={output} onChange={setOutput}
            options={automationOutputs.map(({ value, label }) => ({ value, label: t(label) }))}/>
        </div>
        <p className="hint">{t('Preview sends the selected audio to OpenAI for transcription and summarization.')}</p>
        <Button type="submit" disabled={running || !recordingId || !apiKey.trim() || !transcriptionModel.trim() || !summaryModel.trim()}>
          {t(running ? 'Transcribing and summarizing…' : 'Generate preview')}
        </Button>
      </fieldset>
    </form>
    {error ? <p role="alert" className="inline-alert inline-alert-error">{t(error)}</p> : null}
    {preview ? <section className="ai-trial-result" aria-label={t('Summary preview')} aria-live="polite">
      <h3>{t('Summary preview')}</h3>
      {preview.result ? <>
        <p className="ai-trial-summary">{preview.result.summary}</p>
        {preview.result.moments.length ? <ul className="ai-case-result">{preview.result.moments.map((moment, index) =>
          <li key={index}><time>{Math.floor(moment.start / 60)}:{String(Math.floor(moment.start % 60)).padStart(2, '0')}</time><span>{moment.note}</span></li>)}</ul> : null}
      </> : <p>{t('No reliable speech was found. Try another recording.')}</p>}
    </section> : null}
    {preview?.result && preview.preview_id ? <WhatsAppDelivery key={preview.preview_id} previewId={preview.preview_id} recordingId={recordingId}
      sending={sending} setSending={setSending} t={t}/> : null}
  </>;
}
