import { useEffect, useState } from 'react';
import { api } from './api.js';
import { automationOutputs, RecordingAutomationTrial } from './recording-automation-trial.js';
import { Button, Field, type Translate } from './ui.js';

type Group = { id: string; name: string };
type Device = { id: string; group_id: string; display_name: string | null; sn: string };

export function RecordingAutomation({ t, canConfigure }: { t: Translate; canConfigure: boolean }) {
  const [trialOpen, setTrialOpen] = useState(false);
  return <div className="ai-automation">
    <section className="content-card ai-tool-card">
      <h2>{t('Send meeting notes to WhatsApp')}</h2>
      <p>{t('Choose a synced recording, generate a summary, then decide whether to send it to WhatsApp.')}</p>
      {!canConfigure ? <p className="hint">{t('Ask a group administrator to configure an automation.')}</p>
        : !window.isSecureContext ? <p className="hint">{t('Open this page over HTTPS to enter credentials from another computer.')}</p>
        : trialOpen ? <RecordingAutomationTrial t={t}/>
        : <Button type="button" onClick={() => setTrialOpen(true)}>{t('Preview one recording')}</Button>}
    </section>
    {canConfigure ? <details className="recording-disclosure">
      <summary>{t('Export an automatic workflow draft')}</summary>
      <AutomationDraft t={t}/>
    </details> : null}
  </div>;
}

function AutomationDraft({ t }: { t: Translate }) {
  const [editing, setEditing] = useState(false);
  const [groups, setGroups] = useState<Group[]>([]);
  const [devices, setDevices] = useState<Device[]>([]);
  const [loading, setLoading] = useState(false);
  const [loadError, setLoadError] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const [group, setGroup] = useState('');
  const [device, setDevice] = useState('');
  const [name, setName] = useState('');
  const [output, setOutput] = useState('meeting');
  const [language, setLanguage] = useState('zh-CN');
  const [recipient, setRecipient] = useState('');
  const [mode, setMode] = useState('review');
  const [saved, setSaved] = useState(false);

  useEffect(() => {
    if (!editing) return;
    const controller = new AbortController();
    setLoading(true);
    setLoadError(false);
    void Promise.all([
      api<Group[]>('/user-groups', { signal: controller.signal }),
      api<Device[]>('/devices', { signal: controller.signal }),
    ]).then(([groupList, deviceList]) => {
      if (controller.signal.aborted) return;
      setGroups(groupList);
      setDevices(deviceList);
      if (groupList.length === 1) setGroup(groupList[0]!.id);
    }, () => {
      if (!controller.signal.aborted) setLoadError(true);
    }).finally(() => {
      if (!controller.signal.aborted) setLoading(false);
    });
    return () => controller.abort();
  }, [editing, attempt]);

  function downloadDraft() {
    const json = JSON.stringify({
      version: 1, name: name.trim(), group_id: group, device_id: device || null,
      provider: 'openai', output, language, channel: 'whatsapp',
      recipient: recipient.trim(), mode,
    }, null, 2);
    const url = URL.createObjectURL(new Blob([json + '\n'], { type: 'application/json' }));
    const link = document.createElement('a');
    link.href = url;
    link.download = 'voicecan-automation.json';
    link.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
    setSaved(true);
  }

  return <>
    {!editing ? <Button type="button" kind="secondary" onClick={() => setEditing(true)}>{t('Prepare workflow')}</Button> : null}
        <details className="recording-disclosure">
          <summary>{t('How to test the workflow')}</summary>
          <ol>
            <li>{t('In Custom links, create an application with permission to read recordings and create temporary download links. Add its token and the platform address to the automation program’s .env file.')}</li>
            <li>{t('Preview one synced recording and check the summary.')}</li>
            <li>{t('Use send to test delivery to the recipient. To run when new recordings sync, configure a signed file.synced webhook and start the program with serve.')}</li>
          </ol>
          <code className="ai-runner-command">node --env-file=.env examples/meeting-assistant/dist/automation.js preview voicecan-automation.json &lt;recording-id&gt;</code>
          <a href="/admin?view=connection-management">{t('Custom links')}</a>
        </details>
    {editing ? <section className="content-card ai-tool-card ai-automation-draft" aria-busy={loading}>
      <header className="ai-draft-header"><h2>{t('Workflow draft')}</h2><Button type="button" kind="ghost" onClick={() => setEditing(false)}>{t('Close')}</Button></header>
      <form onSubmit={(event) => { event.preventDefault(); if (group && name.trim() && /^\+[1-9]\d{7,14}$/.test(recipient.trim())) downloadDraft(); }}
        onChange={() => setSaved(false)}>
        <div className="ai-form-grid">
          <Field id="automation-name" label={t('Workflow name')} placeholder={t('Meeting notes to WhatsApp')} value={name} onChange={setName} required maxLength={100}/>
          <Field id="automation-group" label={t('Device group')} value={group} disabled={loading} onChange={(value) => { setGroup(value); setDevice(''); setSaved(false); }}
            options={groups.map((item) => ({ value: item.id, label: item.name }))}/>
          <Field id="automation-device" label={t('Source device')} value={device} disabled={!group} onChange={(value) => { setDevice(value); setSaved(false); }}
            options={[{ value: '', label: t('All devices in the group') }, ...devices.filter((item) => item.group_id === group).map((item) => ({ value: item.id, label: item.display_name || item.sn }))]}/>
          <Field id="automation-output" label={t('Output')} value={output} onChange={(value) => { setOutput(value); setSaved(false); }}
            options={automationOutputs.map(({ value, label }) => ({ value, label: t(label) }))}/>
          <Field id="automation-language" label={t('Output language')} value={language} onChange={(value) => { setLanguage(value); setSaved(false); }}
            options={[{ value: 'zh-CN', label: '中文' }, { value: 'en', label: 'English' }]}/>
          <Field id="automation-recipient" type="tel" label={t('WhatsApp recipient')} hint={t('Include the country code, for example +15550100200.')}
            value={recipient} onChange={setRecipient} required maxLength={16}/>
          <Field id="automation-mode" label={t('Send mode')} value={mode} onChange={(value) => { setMode(value); setSaved(false); }}
            options={[{ value: 'review', label: t('Review before sending') }, { value: 'automatic', label: t('Send automatically when enabled') }]}/>
        </div>
        {loadError ? <div role="alert" className="inline-alert inline-alert-error">
          <p>{t('Could not load workflow sources.')}</p><Button type="button" kind="secondary" onClick={() => setAttempt((value) => value + 1)}>{t('Try again')}</Button>
        </div> : null}
        {recipient && !/^\+[1-9]\d{7,14}$/.test(recipient.trim()) ? <p className="hint" role="status">{t('Enter a phone number with its country code.')}</p> : null}
        <div className="ai-setup-actions">
          <Button type="submit" disabled={loading || loadError || !group || !name.trim() || !/^\+[1-9]\d{7,14}$/.test(recipient.trim())}>{t('Download draft')}</Button>
          {saved ? <span role="status" className="hint">{t('Draft downloaded. Import it on the runner to test the workflow.')}</span> : null}
        </div>
      </form>
    </section> : null}
  </>;
}
