import { useCallback, useContext, useEffect, useState } from 'react';
import { api } from './api.js';
import { LocaleContext } from './i18n.js';
import { canReadRecording, formatRecordingDuration, recordingTitle, type RecordingEntry, type RecordingPage } from './recording-entry.js';
import { recordingTask, recordingVerificationTask } from './recording-task.js';
import { displayDemoName } from './resource-labels.js';
import { Button, Field, Select, type Translate } from './ui.js';

export const primaryAiClients = ['codex', 'claude_code', 'claude', 'deepseek_harness'] as const;
export const otherAiClients = ['workbuddy', 'openclaw', 'generic'] as const;
export type AiClient = typeof primaryAiClients[number] | typeof otherAiClients[number];
export const aiClientNames: Record<AiClient, string> = {
  codex: 'Codex', claude_code: 'Claude Code', claude: 'Claude Desktop', deepseek_harness: 'DeepSeek Harness',
  workbuddy: 'WorkBuddy', openclaw: 'OpenClaw', generic: 'Other MCP client',
};

const meetingTask = 'List the discussion points, decisions and explicit action items. Include timestamps.';

export function RecordingTrial({ t, recordingId, serverName, groupId, client }: {
  t: Translate; recordingId?: string | undefined; serverName: string; groupId: string; client: AiClient;
}) {
  const locale = useContext(LocaleContext);
  const [recordings, setRecordings] = useState<RecordingEntry[]>([]);
  const [selectedId, setSelectedId] = useState(recordingId ?? '');
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState(false);
  const [copyResult, setCopyResult] = useState<{ task: string; state: 'copied' | 'failed' }>();
  const selected = recordings.find((file) => file.id === selectedId);
  const empty = !loading && !loadError && !recordings.length;
  const task = empty ? recordingVerificationTask({ locale, serverName })
    : selected ? recordingTask({ mode: 'recordings', locale, recordingId: selected.id, serverName }) + '\n\n' + t(meetingTask) : '';
  const copyState = copyResult?.task === task ? copyResult.state : undefined;

  const loadRecordings = useCallback(async (signal?: AbortSignal) => {
    setLoading(true);
    setLoadError(false);
    const params = new URLSearchParams({ status: 'synced', limit: '50', sort: 'recorded_desc' });
    if (groupId) params.set('group_id', groupId);
    try {
      const page = await api<RecordingPage>('/files?' + params, { signal: signal ?? null });
      const items = page.items.filter(canReadRecording);
      if (recordingId && !items.some((file) => file.id === recordingId)) {
        params.set('search', recordingId);
        const match = await api<RecordingPage>('/files?' + params, { signal: signal ?? null });
        const linked = match.items.find((file) => file.id === recordingId && canReadRecording(file));
        if (linked) items.unshift(linked);
      }
      if (signal?.aborted) return;
      setRecordings(items);
    } catch {
      if (!signal?.aborted) setLoadError(true);
    } finally {
      if (!signal?.aborted) setLoading(false);
    }
  }, [groupId, recordingId]);

  useEffect(() => {
    const controller = new AbortController();
    void loadRecordings(controller.signal);
    return () => controller.abort();
  }, [loadRecordings]);

  async function copy() {
    if (!task) return;
    try {
      await navigator.clipboard.writeText(task);
      setCopyResult({ task, state: 'copied' });
    } catch {
      setCopyResult({ task, state: 'failed' });
    }
  }

  if (loading) return <p role="status">{t('Loading recordings…')}</p>;
  if (loadError) return <p role="alert" className="hint">{t('Could not load recordings.')} <Button type="button" kind="ghost" readOnlySafe onClick={() => void loadRecordings()}>{t('Try again')}</Button></p>;

  const tool = t(aiClientNames[client]);
  const pickerLabel = t('Recent synced recordings');
  return <>
    <p>{t(empty ? 'There are no synced recordings yet. Paste the test into {tool} to check the MCP connection.'
      : 'Choose one recording and paste the task into {tool} to summarize it.', { tool })}</p>
    {!empty ? <div className="ai-mcp-recording-picker">
      <Field id="mcp-trial-recording" label={pickerLabel}>
        <Select id="mcp-trial-recording" ariaLabel={pickerLabel} value={selectedId} searchable
          onChange={(id) => { setSelectedId(id); setCopyResult(undefined); }}
          placeholder={t('Choose a synced recording')}
          options={recordings.map((file) => ({
            value: file.id, label: recordingTitle(file, locale, t),
            description: file.device_name ? displayDemoName(file.device_id, file.device_name, t) : file.device_sn ?? undefined,
            meta: formatRecordingDuration(file.media?.duration_ms ?? file.timing?.duration_ms),
          }))}/>
      </Field>
    </div> : null}
    <div className="ai-setup-actions ai-mcp-footer">
      <Button type="button" readOnlySafe icon="copy" disabled={!task} onClick={() => void copy()}>{t(empty ? 'Copy connection test' : 'Copy analysis task')}</Button>
      {task && copyState ? <span role="status" className="hint">{t(copyState === 'copied'
        ? 'Task copied. Paste it into your connected tool.' : 'Copy failed. Select and copy the text below.')}</span> : null}
    </div>
    {task && copyState === 'failed' ? <p className="recording-task-text">{task}</p> : null}
  </>;
}

const quote = (value: string) => "'" + value.replaceAll("'", "'\\''") + "'";
const shell = (...parts: string[]) => parts.map(quote).join(' ');

export const metadataScopes = ['devices:read', 'recordings:read', 'events:read'];
export const recordingScopes = [...metadataScopes, 'recordings:download_link:create', 'recordings:download_link:revoke'];

export function remoteMcpAddress(value: string): string | undefined {
  try {
    const url = new URL(value);
    if (url.protocol === 'https:' && !url.username && !url.password && !['localhost', '127.0.0.1', '[::1]'].includes(url.hostname)) return url.href;
  } catch { /* No configured remote address. */ }
  return undefined;
}

export function RemoteToolSetup({ t, client, url, name, scopes, applicationName, copy }: {
  t: Translate; client: AiClient; url: string; name: string; scopes: string[]; applicationName: string; copy: (value: string) => void;
}) {
  if (client === 'claude') return <>
    <p>{t('In Claude Desktop, open Customize → Connectors. Add a custom connector with this MCP address.')}</p>
    <p>{t('Choose automatic OAuth registration, then sign in and select {application}.', { application: applicationName })}</p>
    <div className="ai-setup-actions">
      <Button type="button" kind="secondary" readOnlySafe icon="copy" onClick={() => copy(url)}>{t('Copy server address')}</Button>
    </div>
  </>;
  const http = { type: 'http', url };
  const claude = { ...http, oauth: { scopes: scopes.join(' ') } };
  let configuration = JSON.stringify({ mcpServers: { [name]: http } }, null, 2);
  let command: string | undefined;
  let login: string | undefined;
  if (client === 'codex') {
    configuration = '[mcp_servers.' + name + ']\nurl = ' + JSON.stringify(url) + '\nscopes = ' + JSON.stringify(scopes) + '\n';
    login = shell('codex', 'mcp', 'login', name, '--scopes', scopes.join(','));
  } else if (client === 'claude_code') {
    configuration = JSON.stringify({ mcpServers: { [name]: claude } }, null, 2);
    command = 'claude ' + shell('mcp', 'add-json', '--scope', 'user', name, JSON.stringify(claude));
  } else if (client === 'openclaw') {
    command = shell('openclaw', 'mcp', 'add', name, '--url', url, '--transport', 'streamable-http', '--auth', 'oauth', '--oauth-scope', scopes.join(' '));
    login = shell('openclaw', 'mcp', 'login', name);
  }

  return <>
    <p>{t('On the authorization page, select {application}.', { application: applicationName })}</p>
    {client === 'codex' ? <p>{t('Add the server entry to your Codex settings, then run the sign-in command.')}</p> : null}
    {client === 'claude_code' ? <p>{t('Run the setup command, then open /mcp in Claude Code to authorize.')}</p> : null}
    {client === 'workbuddy' ? <p>{t('In WorkBuddy, open Plugins → MCP Servers → Configure MCP. Merge the entry, save it and follow the sign-in prompt if supported.')}</p> : null}
    {client === 'openclaw' ? <p>{t('Stop the OpenClaw Gateway during setup, then start it again after signing in.')}</p> : null}
    {client === 'generic' ? <p>{t('Use a client that supports remote MCP and browser authorization.')}</p> : null}
    <div className="ai-setup-actions">
      <Button type="button" kind="secondary" readOnlySafe icon="copy" onClick={() => copy(command ?? configuration)}>{t(command ? 'Copy setup command' : 'Copy configuration')}</Button>
      {login ? <Button type="button" kind="secondary" readOnlySafe onClick={() => copy(login!)}>{t('Copy sign-in command')}</Button> : null}
      <Button type="button" kind="ghost" readOnlySafe onClick={() => copy(url)}>{t('Copy server address')}</Button>
    </div>
    <details className="recording-disclosure">
      <summary>{t('View manual configuration')}</summary>
      {command ? <pre><code>{command}</code></pre> : null}
      {login ? <pre><code>{login}</code></pre> : null}
      <pre><code>{configuration}</code></pre>
    </details>
  </>;
}
