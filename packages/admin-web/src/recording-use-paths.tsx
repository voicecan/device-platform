import { useCallback, useContext, useEffect, useState } from 'react';
import { api } from './api.js';
import { LocaleContext } from './i18n.js';
import { canReadRecording, formatRecordingDuration, recordingTitle, type RecordingEntry, type RecordingPage } from './recording-entry.js';
import { recordingTask, recordingVerificationTask } from './recording-task.js';
import { displayDemoName } from './resource-labels.js';
import { Button, Field, Select, type Translate } from './ui.js';

/**
 * Every agent is a local client — a desktop app, a CLI, or a cloud service with
 * an installed client — so "where the agent runs" is not a question the operator
 * has to answer. What differs is only how much reach the server needs:
 *
 *   stdio : the client runs the server handshake on this computer
 *   http  : the client fetches an MCP address (loopback, LAN, or public HTTPS)
 *   both  : prefer stdio on this computer, fall back to an address when public
 */
export type AiClientTransport = 'stdio' | 'http' | 'both';

export const aiClientOrder = [
  'codex', 'dots', 'grok',
  'claude', 'claude_duet', 'muse',
  'hermes', 'openclaw', 'workbuddy',
  'deepseek_harness', 'qwen_work',
] as const;
export type BuiltInAiClient = typeof aiClientOrder[number];

/** Clients without a dedicated card; they accept either transport. */
export const otherAiClients = ['generic'] as const;
export type AiClient = BuiltInAiClient | typeof otherAiClients[number];

export const aiClientCatalog: Record<BuiltInAiClient, { name: string; transport: AiClientTransport }> = {
  codex: { name: 'Codex', transport: 'both' },
  dots: { name: 'Dots', transport: 'http' },
  grok: { name: 'Grok Bot', transport: 'http' },
  claude: { name: 'Claude Desktop', transport: 'both' },
  claude_duet: { name: 'Claude Duet', transport: 'http' },
  muse: { name: 'Muse', transport: 'http' },
  hermes: { name: 'Hermes', transport: 'both' },
  openclaw: { name: 'OpenClaw', transport: 'both' },
  workbuddy: { name: 'WorkBuddy', transport: 'both' },
  deepseek_harness: { name: 'DeepSeek Harness', transport: 'stdio' },
  qwen_work: { name: 'QwenWork', transport: 'http' },
};

export const aiClientNames: Record<AiClient, string> = {
  ...Object.fromEntries(aiClientOrder.map((id) => [id, aiClientCatalog[id].name])) as Record<BuiltInAiClient, string>,
  generic: 'Other MCP client',
};

/** A client that cannot fall back to stdio has to be given an address. */
export function aiClientTransport(client: AiClient): AiClientTransport {
  return client === 'generic' ? 'both' : aiClientCatalog[client].transport;
}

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

export type AccessPreset = 'metadata' | 'recordings' | 'control';
export const metadataScopes = ['devices:read', 'recordings:read', 'events:read'];
export const recordingScopes = [...metadataScopes, 'recordings:download_link:create', 'recordings:download_link:revoke'];
/** Full device control: adds synchronization and command state. */
export const controlScopes = [...recordingScopes, 'devices:sync', 'commands:read'];

export function scopesForPreset(preset: AccessPreset): readonly string[] {
  return preset === 'control' ? controlScopes : preset === 'recordings' ? recordingScopes : metadataScopes;
}

/** Shared application name: one connection per group, widened on request. */
export const agentAccessApplicationName = 'Voicecan AI · Agent access';

/**
 * Body for widening that connection to a higher preset. The permissions endpoint
 * is version-checked, so the change must carry the version the page read; without
 * it the server rejects the request as invalid.
 */
export function agentAccessWideningBody(version: number, scopes: readonly string[], missing: readonly string[]): Record<string, unknown> {
  return { version, permissions: [...scopes], reason: `Add ${missing.join(', ')} from Agent Access` };
}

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
  const http = { type: 'http', url };
  const claude = { ...http, oauth: { scopes: scopes.join(' ') } };
  let configuration = JSON.stringify({ mcpServers: { [name]: http } }, null, 2);
  let command: string | undefined;
  let login: string | undefined;
  if (client === 'codex') {
    configuration = '[mcp_servers.' + name + ']\nurl = ' + JSON.stringify(url) + '\nscopes = ' + JSON.stringify(scopes) + '\n';
    login = shell('codex', 'mcp', 'login', name, '--scopes', scopes.join(','));
  } else if (client === 'openclaw') {
    command = shell('openclaw', 'mcp', 'add', name, '--url', url, '--transport', 'streamable-http', '--auth', 'oauth', '--oauth-scope', scopes.join(' '));
    login = shell('openclaw', 'mcp', 'login', name);
  }

  // Cloud agents are configured in the product's own UI: there is no config file
  // to paste, so the page offers the address and where to register it.
  if (client === 'claude' || client === 'claude_duet' || client === 'dots') return <>
    <p>{client === 'dots'
      ? t('In ChatGPT, open Settings → Connectors, add a custom MCP app with this address, then sign in.')
      : client === 'claude'
        ? t('In Claude Desktop, open Customize → Connectors, add a custom connector with this address, then sign in.')
        : t('In Claude, open Customize → Connectors, add a custom connector with this address, then sign in.')}</p>
    <p>{t('On the authorization page, select {application}.', { application: applicationName })}</p>
    <div className="ai-setup-actions">
      <Button type="button" kind="secondary" readOnlySafe icon="copy" onClick={() => copy(url)}>{t('Copy server address')}</Button>
    </div>
  </>;
  return <>
    <p>{t('On the authorization page, select {application}.', { application: applicationName })}</p>
    {client === 'codex' ? <p>{t('Add the server entry to your Codex settings, then run the sign-in command.')}</p> : null}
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
