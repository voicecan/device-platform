import { displayDemoName } from './resource-labels.js';
import { useContext, useEffect, useState } from 'react';
import { api, errorMessage } from './api.js';
import { errorCopy } from './i18n.js';
import { Button, collectionOf, DataTable, Field, FlowHeader, Icon, ResourcePicker } from './ui.js';
import type { Translate } from './ui.js';
import { McpQuickStart } from './mcp-quick-start.js';
import { LocaleContext } from './i18n.js';
import { canReadRecording, recordingTitle, type RecordingEntry } from './recording-entry.js';
import { readRecordingFilters, recordingWorkspaceLink } from './recording-query.js';

type Runner = <T>(operation: () => Promise<T>) => Promise<T | undefined>;
type Permission = { code: string; resource: string; action: string; risk: string; description: string };
type Catalog = { permissions: Permission[]; templates: Record<string, string[]> };
type WebhookFilter = { event_types?: string[]; device_ids?: string[]; attributes?: number[] };
type WebhookEndpoint = Record<string, unknown> & { id: string; url: string; filter?: WebhookFilter };
type OAuthClient = Record<string, unknown> & { id: string; application_id: string; name: string; redirect_uris: string[]; scopes: string[]; status: string };
type ApplicationDetail = {
  id: string; group_id: string; name: string; description: string | null; environment: string; status: string; channels: string[]; version: number;
  permissions: string[]; policies: Record<string, unknown>; credentials: Array<Record<string, unknown>>; collaborators: Array<Record<string, unknown>>; webhooks: WebhookEndpoint[];
};

const tabs = ['Overview', 'Create application', 'Permissions', 'Credentials', 'Collaborators', 'Download policy', 'MCP / OAuth', 'Webhooks', 'Usage and audit'] as const;
const webhookEventTypeOptions = [
  'recording.discovered', 'recording.sync_started', 'file.synced', 'recording.sync_failed', 'recording.deleted', 'recording.legal_hold_changed',
  'device.online', 'device.offline', 'device.capabilities_changed', 'command.succeeded', 'command.failed', 'command.expired',
] as const;
const webhookAttributeOptions = ['0', '1', '2'] as const;
const viewerCredentialScopes = ['devices:read', 'commands:read', 'recordings:read', 'files:read', 'recordings:download_link:create', 'events:read'];

function MultiChoicePicker({ legend, hint, options, selected, setSelected, t }: {
  legend: string; hint: string; options: readonly { value: string; label: string; description?: string }[]; selected: string[]; setSelected: (values: string[]) => void; t: Translate;
}) {
  const toggle = (value: string): void => setSelected(selected.includes(value) ? selected.filter((item) => item !== value) : [...selected, value]);
  return <fieldset className="choice-picker field-wide"><legend>{legend}</legend><div className="choice-picker-heading"><p>{hint}</p><div><Button kind="ghost" onClick={() => setSelected(options.map((option) => option.value))}>{t('Select all')}</Button><Button kind="ghost" onClick={() => setSelected([])}>{t('Clear all')}</Button></div></div><div className="choice-grid">{options.map((option) => <label key={option.value}><input type="checkbox" checked={selected.includes(option.value)} onChange={() => toggle(option.value)}/><span><strong>{option.label}</strong>{option.description ? <small>{option.description}</small> : null}</span></label>)}</div></fieldset>;
}

function ScopePicker({ catalog, scopes, setScopes, t, allowedScopes }: { catalog: Catalog | undefined; scopes: string[]; setScopes: (scopes: string[]) => void; t: Translate; allowedScopes?: readonly string[] }) {
  return <fieldset className="scope-picker field-wide"><legend>{t('Permissions')}</legend><p>{t('Permissions are loaded from the server catalog and shared by REST and MCP.')}</p><div>{catalog?.permissions.map((permission) => { const allowed = allowedScopes === undefined || allowedScopes.includes(permission.code); return <label key={permission.code}><input type="checkbox" checked={allowed && scopes.includes(permission.code)} disabled={!allowed} onChange={() => setScopes(scopes.includes(permission.code) ? scopes.filter((scope) => scope !== permission.code) : [...scopes, permission.code])}/><span><code>{permission.code}</code><small>{t(permission.description)} · <span className="scope-meta">{t(permission.risk)}</span>{allowed ? null : <> · <span className="scope-meta">{t('Not enabled for this Application')}</span></>}</small></span></label>; })}</div></fieldset>;
}

type UsageBucket = { channel: string; bucket_start: string; request_count: number; error_count: number; rate_limited_count: number; download_grant_count: number; download_consume_count: number; sync_command_count: number };
type UsageSummary = { request_count: number | null; error_count: number | null; average_duration_ms: number | null };
type AuditRow = { id: string; actor_id: string | null; action: string; result: string; reason: string | null; created_at: string };

function UsagePanel({ id, t }: { id: string; t: Translate }) {
  const locale = useContext(LocaleContext);
  const [usage, setUsage] = useState<{ summary_24h: UsageSummary; buckets: UsageBucket[] }>();
  const [audit, setAudit] = useState<AuditRow[]>([]);
  const [state, setState] = useState<'loading' | 'ready' | 'error'>('loading');
  const [message, setMessage] = useState('');
  useEffect(() => {
    if (!id) return;
    let active = true;
    setState('loading'); setMessage('');
    Promise.all([
      api<{ summary_24h: UsageSummary; buckets: UsageBucket[] }>(`/open-platform/applications/${encodeURIComponent(id)}/usage`),
      api<AuditRow[]>(`/open-platform/applications/${encodeURIComponent(id)}/audit`),
    ]).then(([usageValue, auditValue]) => {
      if (!active) return;
      setUsage({ summary_24h: usageValue.summary_24h, buckets: usageValue.buckets.slice(0, 24) });
      setAudit(auditValue.slice(0, 50));
      setState('ready');
    }, (cause) => { if (active) { setState('error'); setMessage(errorMessage(cause)); } });
    return () => { active = false; };
  }, [id]);
  if (state === 'loading') return <div className="loading-panel field-wide" role="status"><span className="spinner"/><span>{t('Loading…')}</span></div>;
  if (state === 'error') return <div className="field-wide"><div className="inline-alert inline-alert-error" role="alert"><p>{t(errorCopy(message))}</p></div></div>;
  const summary = usage?.summary_24h;
  const buckets = (usage?.buckets ?? []).filter((bucket) => bucket.request_count > 0);
  const number = (value: number | null | undefined): string => String(value ?? 0);
  return <>
    <dl className="detail-grid field-wide">
      <div><dt>{t('Requests (24h)')}</dt><dd><strong>{number(summary?.request_count)}</strong></dd></div>
      <div><dt>{t('Errors (24h)')}</dt><dd><strong>{number(summary?.error_count)}</strong></dd></div>
      <div><dt>{t('Average duration')}</dt><dd><strong>{summary?.average_duration_ms === null || summary?.average_duration_ms === undefined ? '—' : `${Math.round(summary.average_duration_ms)} ms`}</strong></dd></div>
    </dl>
    <div className="field-wide"><h3>{t('Hourly usage')}</h3>
      <DataTable t={t} data={buckets.map((bucket) => ({
        Hour: new Date(bucket.bucket_start).toLocaleString(locale),
        Channel: bucket.channel,
        Requests: bucket.request_count,
        Errors: bucket.error_count,
        'Rate limited': bucket.rate_limited_count,
        'Download grants': bucket.download_grant_count,
        'Sync commands': bucket.sync_command_count,
      }))} emptyMessage={t('No requests recorded for this application yet.')} pageSize={8}/>
    </div>
    <div className="field-wide"><h3>{t('Recent activity')}</h3>
      <DataTable t={t} data={audit.map((row) => ({
        Time: new Date(row.created_at).toLocaleString(locale),
        Action: t(row.action),
        Actor: row.actor_id ?? '—',
        Result: row.result,
        Reason: row.reason ?? '—',
      }))} emptyMessage={t('No audit entries for this application yet.')} pageSize={8}/>
    </div>
  </>;
}

function ApplicationSelector({ value, onChange, t }: { value: string; onChange: (value: string) => void; t: Translate }) {
  return <ResourcePicker id="open-platform-application" label={t('Application')} endpoint="/open-platform/applications" value={value} onChange={onChange} t={t} required selectFirst/>;
}


export function OpenPlatformWorkspace({ t, canConfigure }: { t: Translate; canConfigure: boolean }) {
  const locale = useContext(LocaleContext);
  const params = new URLSearchParams(location.search);
  const selectedId = params.get('analyze_recording') ?? '';
  const [selected, setSelected] = useState<RecordingEntry>();
  const [selectionError, setSelectionError] = useState(false);

  useEffect(() => {
    if (!selectedId) return;
    const controller = new AbortController();
    void api<RecordingEntry>('/files/' + encodeURIComponent(selectedId), { signal: controller.signal }).then((file) => {
      if (controller.signal.aborted) return;
      if (canReadRecording(file)) setSelected(file);
      else setSelectionError(true);
    }, () => {
      if (!controller.signal.aborted) setSelectionError(true);
    });
    return () => controller.abort();
  }, [selectedId]);

  const returnHref = recordingWorkspaceLink('files', readRecordingFilters(params), selectedId || undefined);
  return <div className="application-workspace ai-workspace">
    <section className="content-card ai-connection-card" aria-labelledby="ai-connection-title">
      <header className="ai-page-heading">
        <div>
          <h1 id="ai-connection-title">{t('MCP')}</h1>
          <p>{t('Use your AI agent to read your recordings and work on what you need.')}</p>
        </div>
      </header>
      {selectedId ? <div className="ai-recording-context" role="status">
        <Icon name="file" size={18}/>
        <span>{selected ? t('Selected recording · {recording}', { recording: recordingTitle(selected, locale, t) })
          : t(selectionError ? 'This recording is no longer available for analysis.' : 'Checking the selected recording…')}</span>
        <a href={returnHref}>{t('Back to recording')}</a>
      </div> : null}
      <McpQuickStart t={t} canConfigure={canConfigure} recordingId={selected?.id}/>
    </section>
  </div>;
}


export function AdvancedApplicationWorkspace({ t, run, initialTab, initialGroupId, readOnly = false }: { t: Translate; run: Runner; initialTab: (typeof tabs)[number]; initialGroupId: string; readOnly?: boolean }) {
  const [tab, setTab] = useState<(typeof tabs)[number]>(initialTab);
  const [catalog, setCatalog] = useState<Catalog>();
  const [applicationId, setApplicationId] = useState('');
  const [detail, setDetail] = useState<ApplicationDetail>();
  const [groupId, setGroupId] = useState(initialGroupId);
  const [name, setName] = useState('');
  const [description, setDescription] = useState('');
  const [environment, setEnvironment] = useState('development');
  const [status, setStatus] = useState('active');
  const [reason, setReason] = useState('');
  const [channels, setChannels] = useState<string[]>(['rest']);
  const [scopes, setScopes] = useState<string[]>([]);
  const [credentialId, setCredentialId] = useState('');
  const [credentialName, setCredentialName] = useState('');
  const [credentialKind, setCredentialKind] = useState('api_token');
  const [expiresAt, setExpiresAt] = useState('');
  const [graceSeconds, setGraceSeconds] = useState('3600');
  const [userId, setUserId] = useState('');
  const [collaboratorRole, setCollaboratorRole] = useState('viewer');
  const [downloadTtl, setDownloadTtl] = useState('300');
  const [redirectTtl, setRedirectTtl] = useState('45');
  const [deliveryMode, setDeliveryMode] = useState('gateway');
  const [requestsPerMinute, setRequestsPerMinute] = useState('300');
  const [downloadPerMinute, setDownloadPerMinute] = useState('30');
  const [oauthName, setOauthName] = useState('');
  const [oauthScopes, setOauthScopes] = useState<string[]>([]);
  const [oauthClients, setOauthClients] = useState<OAuthClient[]>([]);
  const [redirectUris, setRedirectUris] = useState('http://127.0.0.1/callback');
  const [webhookUrl, setWebhookUrl] = useState('');
  const [webhookId, setWebhookId] = useState('');
  const [webhookEventTypes, setWebhookEventTypes] = useState<string[]>(['file.synced']);
  const [webhookDeviceIds, setWebhookDeviceIds] = useState<string[]>([]);
  const [webhookAttributes, setWebhookAttributes] = useState<string[]>([]);
  const [webhookDevices, setWebhookDevices] = useState<readonly Record<string, unknown>[]>([]);
  const [webhookDeliveryId, setWebhookDeliveryId] = useState('');
  const [backfillFrom, setBackfillFrom] = useState('');
  const [backfillTo, setBackfillTo] = useState('');
  const [backfillPreview, setBackfillPreview] = useState<{ resource_version: string; confirmation_token: string }>();

  useEffect(() => { let active = true; void api<Catalog>('/open-platform/permission-catalog').then((value) => { if (active) { setCatalog(value); setScopes(value.templates.metadata_reader ?? []); } }); return () => { active = false; }; }, []);
  const loadDetail = async (id = applicationId): Promise<ApplicationDetail | undefined> => {
    if (!id) return undefined; const value = await api<ApplicationDetail>(`/open-platform/applications/${encodeURIComponent(id)}`); const accountScopes = readOnly ? value.permissions.filter((scope) => viewerCredentialScopes.includes(scope)) : value.permissions; setDetail(value); setName(value.name); setDescription(value.description ?? ''); setEnvironment(value.environment); setStatus(value.status); setChannels(value.channels); setScopes(accountScopes); setOauthScopes(accountScopes); setDownloadTtl(String(value.policies.download_ttl_seconds ?? 300)); setRedirectTtl(String(value.policies.s3_redirect_ttl_seconds ?? 45)); setDeliveryMode(String(value.policies.download_delivery_mode ?? 'gateway')); setRequestsPerMinute(String(value.policies.requests_per_minute ?? 300)); setDownloadPerMinute(String(value.policies.download_grants_per_minute ?? 30)); return value;
  };
  const loadOAuthClients = async (id = applicationId): Promise<OAuthClient[]> => {
    if (!id) { setOauthClients([]); return []; }
    const value = await api<OAuthClient[]>(`/open-platform/applications/${encodeURIComponent(id)}/oauth-clients`);
    setOauthClients(value);
    return value;
  };
  useEffect(() => {
    setDetail(undefined); setCredentialId(''); setOauthClients([]); setWebhookId(''); setWebhookUrl(''); setWebhookEventTypes(['file.synced']); setWebhookDeviceIds([]); setWebhookAttributes([]); setWebhookDeliveryId(''); setBackfillPreview(undefined);
    if (applicationId) void loadDetail(applicationId);
  }, [applicationId]);
  useEffect(() => {
    if (tab !== 'MCP / OAuth' || !applicationId) return;
    let active = true;
    void api<OAuthClient[]>(`/open-platform/applications/${encodeURIComponent(applicationId)}/oauth-clients`).then((value) => { if (active) setOauthClients(value); });
    return () => { active = false; };
  }, [tab, applicationId]);
  useEffect(() => {
    if (!detail?.group_id) { setWebhookDevices([]); return; }
    let active = true;
    void api('/devices').then((value) => { if (active) setWebhookDevices(collectionOf(value).filter((device) => String(device.group_id) === detail.group_id)); }, () => { if (active) setWebhookDevices([]); });
    return () => { active = false; };
  }, [detail?.group_id]);
  useEffect(() => {
    const endpoint = detail?.webhooks.find((item) => item.id === webhookId);
    if (!endpoint) return;
    setWebhookEventTypes(endpoint.filter?.event_types ?? []);
    setWebhookDeviceIds(endpoint.filter?.device_ids ?? []);
    setWebhookAttributes((endpoint.filter?.attributes ?? []).map(String));
    setBackfillPreview(undefined);
  }, [webhookId, detail?.webhooks]);
  useEffect(() => { setBackfillPreview(undefined); }, [webhookEventTypes, backfillFrom, backfillTo]);
  const toggleChannel = (channel: string) => setChannels((current) => current.includes(channel) ? current.filter((item) => item !== channel) : [...current, channel]);
  const refresh = () => void run(() => loadDetail());

  return <div className="operation-layout"><FlowHeader eyebrow={t('Open platform')} title={t('Application control plane')} description={t('Manage one Application identity across REST, MCP, Webhook, permissions, credentials, quotas and recording delivery.')} icon="code"/>
    <div className="operation-tabs" role="tablist">{tabs.map((item) => <button type="button" role="tab" aria-selected={tab === item} className={tab === item ? 'active' : undefined} key={item} onClick={() => setTab(item)}>{t(item)}</button>)}</div>
    <div className="operation-card"><form className="form-grid" onSubmit={(event) => event.preventDefault()}>
      {tab !== 'Create application' ? <ApplicationSelector value={applicationId} onChange={setApplicationId} t={t}/> : null}
      {tab === 'Create application' ? <><ResourcePicker id="open-platform-group" label={t('Group')} endpoint="/user-groups" value={groupId} onChange={setGroupId} t={t} required/><Field id="application-name" label={t('Application name')} value={name} onChange={setName} required/><Field id="application-description" label={t('Description')} value={description} onChange={setDescription} wide/><Field id="application-environment" label={t('Environment')} value={environment} onChange={setEnvironment} options={['development', 'staging', 'production'].map((value) => ({ value, label: t(value) }))}/><fieldset className="scope-picker field-wide"><legend>{t('Channels')}</legend><div>{['rest', 'mcp_stdio', 'mcp_remote', 'webhook'].map((channel) => <label key={channel}><input type="checkbox" checked={channels.includes(channel)} onChange={() => toggleChannel(channel)}/><code>{channel}</code></label>)}</div></fieldset><ScopePicker catalog={catalog} scopes={scopes} setScopes={setScopes} t={t}/><Field id="application-create-reason" label={t('Reason')} value={reason} onChange={setReason} wide required/><div className="form-actions"><Button icon="code" disabled={!groupId || !name.trim() || channels.length === 0} onClick={() => void run(async () => { const created = await api<ApplicationDetail>('/open-platform/applications', { method: 'POST', body: JSON.stringify({ group_id: groupId, name: name.trim(), description: description.trim(), environment, channels, permissions: scopes, reason: reason.trim() }) }); setApplicationId(created.id); setDetail(created); setTab('Overview'); return created; })}>{t('Create application')}</Button></div></> : null}
      {tab === 'Overview' && detail ? <><Field id="application-name" label={t('Application name')} value={name} onChange={setName} required/><Field id="application-description" label={t('Description')} value={description} onChange={setDescription} wide/><Field id="application-status" label={t('Status')} value={status} onChange={setStatus} options={(detail.status === 'archived' ? ['archived'] : ['active', 'suspended']).map((value) => ({ value, label: t(value) }))}/><fieldset className="scope-picker field-wide"><legend>{t('Channels')}</legend><div>{['rest', 'mcp_stdio', 'mcp_remote', 'webhook'].map((channel) => <label key={channel}><input type="checkbox" checked={channels.includes(channel)} disabled={detail.status === 'archived'} onChange={() => toggleChannel(channel)}/><code>{channel}</code></label>)}</div></fieldset><Field id="application-update-reason" label={t('Change reason')} value={reason} onChange={setReason} wide required/><div className="form-actions"><Button disabled={detail.status === 'archived'} onClick={() => void run(async () => { const updated = await api<ApplicationDetail>(`/open-platform/applications/${encodeURIComponent(applicationId)}`, { method: 'PATCH', body: JSON.stringify({ version: detail.version, name: name.trim(), description: description.trim(), status, channels, reason: reason.trim() }) }); setDetail(updated); return updated; })}>{t('Save application')}</Button><Button kind="secondary" icon="refresh" onClick={refresh}>{t('Refresh')}</Button><Button kind="danger" disabled={detail.status === 'archived'} onClick={() => { if (globalThis.confirm(t('Archive this Application and revoke its credentials, OAuth tokens, download grants, and Webhooks?'))) void run(async () => { const archived = await api<{ id: string; status: string }>(`/open-platform/applications/${encodeURIComponent(applicationId)}`, { method: 'DELETE', body: JSON.stringify({ reason: reason.trim() }) }); await loadDetail(); return archived; }); }}>{t('Archive application')}</Button></div><div className="field-wide"><DataTable data={detail} t={t}/></div></> : null}
      {tab === 'Permissions' && detail ? <><ScopePicker catalog={catalog} scopes={scopes} setScopes={setScopes} t={t}/><Field id="permission-reason" label={t('Permission change reason')} value={reason} onChange={setReason} wide required/><div className="impact-note field-wide"><strong>{t('Immediate enforcement')}</strong><p>{t('Removing a permission immediately reduces active credential scopes. Adding a high-risk permission affects REST and MCP tool availability.')}</p></div><div className="form-actions"><Button kind="danger" onClick={() => void run(async () => { const updated = await api(`/open-platform/applications/${encodeURIComponent(applicationId)}/permissions`, { method: 'PUT', body: JSON.stringify({ version: detail.version, permissions: scopes, reason: reason.trim() }) }); await loadDetail(); return updated; })}>{t('Update permissions')}</Button></div></> : null}
      {tab === 'Credentials' && detail ? <><Field id="credential-name" label={t('Credential name')} value={credentialName} onChange={setCredentialName}/><Field id="credential-kind" label={t('Kind')} value={credentialKind} onChange={setCredentialKind} options={['api_token', 'mcp_stdio_token'].map((value) => ({ value, label: t(value) }))}/><Field id="credential-expiry" label={t('Expires at')} value={expiresAt} onChange={setExpiresAt} type="datetime-local"/><ScopePicker catalog={catalog} scopes={scopes} setScopes={setScopes} allowedScopes={readOnly ? viewerCredentialScopes.filter((scope) => detail.permissions.includes(scope)) : detail.permissions} t={t}/><Field id="credential-reason" label={t('Reason')} value={reason} onChange={setReason} wide required/><div className="form-actions"><Button readOnlySafe onClick={() => void run(async () => { const created = await api(`/open-platform/applications/${encodeURIComponent(applicationId)}/credentials`, { method: 'POST', body: JSON.stringify({ name: credentialName.trim(), kind: credentialKind, scopes, ...(expiresAt ? { expires_at: new Date(expiresAt).toISOString() } : {}), reason: reason.trim() }) }); await loadDetail(); return created; })}>{t('Create credential')}</Button></div><div className="section-divider field-wide"><span>{t('Credential lifecycle')}</span></div><Field id="credential-id" label={t('Credential ID')} value={credentialId} onChange={setCredentialId} options={detail.credentials.map((credential) => ({ value: String(credential.id), label: `${String(credential.name)} · ${String(credential.status)}` }))}/><Field id="credential-grace" label={t('Rotation grace seconds')} value={graceSeconds} onChange={setGraceSeconds} type="number"/><div className="form-actions"><Button kind="secondary" onClick={() => void run(async () => { const rotated = await api(`/open-platform/applications/${encodeURIComponent(applicationId)}/credentials/${encodeURIComponent(credentialId)}/rotate`, { method: 'POST', body: JSON.stringify({ grace_seconds: Number(graceSeconds), reason: reason.trim() }) }); await loadDetail(); return rotated; })}>{t('Rotate')}</Button><Button kind="secondary" onClick={() => void run(async () => { const changed = await api(`/open-platform/applications/${encodeURIComponent(applicationId)}/credentials/${encodeURIComponent(credentialId)}/suspend`, { method: 'POST', body: JSON.stringify({ suspended: true, reason: reason.trim() }) }); await loadDetail(); return changed; })}>{t('Suspend')}</Button><Button kind="danger" onClick={() => { if (globalThis.confirm(t('Mark this credential leaked and revoke it?'))) void run(async () => { const changed = await api(`/open-platform/applications/${encodeURIComponent(applicationId)}/credentials/${encodeURIComponent(credentialId)}/mark-leaked`, { method: 'POST', body: JSON.stringify({ reason: reason.trim() }) }); await loadDetail(); return changed; }); }}>{t('Mark leaked')}</Button><Button kind="danger" onClick={() => { if (globalThis.confirm(t('Revoke this credential?'))) void run(async () => { const changed = await api(`/open-platform/applications/${encodeURIComponent(applicationId)}/credentials/${encodeURIComponent(credentialId)}`, { method: 'DELETE', body: JSON.stringify({ reason: reason.trim() }) }); await loadDetail(); return changed; }); }}>{t('Revoke')}</Button></div><div className="field-wide"><DataTable data={detail.credentials} t={t}/></div></> : null}
      {tab === 'Collaborators' && detail ? <><ResourcePicker id="application-collaborator" label={t('User')} endpoint="/users" value={userId} onChange={setUserId} t={t} required/><Field id="collaborator-role" label={t('Role')} value={collaboratorRole} onChange={setCollaboratorRole} options={['developer', 'viewer'].map((value) => ({ value, label: t(value) }))}/><Field id="collaborator-reason" label={t('Reason')} value={reason} onChange={setReason} wide required/><div className="form-actions"><Button onClick={() => void run(async () => { const updated = await api(`/open-platform/applications/${encodeURIComponent(applicationId)}/collaborators`, { method: 'POST', body: JSON.stringify({ user_id: userId, role: collaboratorRole, reason: reason.trim() }) }); await loadDetail(); return updated; })}>{t('Add or update collaborator')}</Button><Button kind="secondary" onClick={() => void run(async () => { const updated = await api('/open-platform/applications/' + encodeURIComponent(applicationId) + '/owner', { method: 'PUT', body: JSON.stringify({ user_id: userId, reason: reason.trim() }) }); await loadDetail(); return updated; })}>{t('Transfer owner')}</Button><Button kind="danger" onClick={() => { if (globalThis.confirm(t('Remove this collaborator?'))) void run(async () => { const removed = await api(`/open-platform/applications/${encodeURIComponent(applicationId)}/collaborators/${encodeURIComponent(userId)}`, { method: 'DELETE', body: JSON.stringify({ reason: reason.trim() }) }); await loadDetail(); return removed; }); }}>{t('Remove collaborator')}</Button></div><div className="field-wide"><DataTable data={detail.collaborators} t={t}/></div></> : null}
      {tab === 'Download policy' && detail ? <><Field id="requests-per-minute" label={t('Requests per minute')} value={requestsPerMinute} onChange={setRequestsPerMinute} type="number"/><Field id="downloads-per-minute" label={t('Download grants per minute')} value={downloadPerMinute} onChange={setDownloadPerMinute} type="number"/><Field id="download-ttl" label={t('Download URL TTL seconds')} value={downloadTtl} onChange={setDownloadTtl} type="number"/><Field id="redirect-ttl" label={t('S3 redirect TTL seconds')} value={redirectTtl} onChange={setRedirectTtl} type="number"/><Field id="delivery-mode" label={t('Delivery mode')} value={deliveryMode} onChange={setDeliveryMode} options={['gateway', 'external_object_only'].map((value) => ({ value, label: t(value) }))}/><Field id="policy-reason" label={t('Reason')} value={reason} onChange={setReason} wide required/><div className="impact-note field-wide"><strong>{t('Recording bytes are not returned by REST or MCP')}</strong><p>{t('S3 uses a short 303 redirect. Filesystem gateway streams only at the dedicated temporary URL; external_object_only rejects local objects.')}</p></div><div className="form-actions"><Button onClick={() => void run(async () => { const updated = await api(`/open-platform/applications/${encodeURIComponent(applicationId)}/policies`, { method: 'PUT', body: JSON.stringify({ requests_per_minute: Number(requestsPerMinute), download_grants_per_minute: Number(downloadPerMinute), download_ttl_seconds: Number(downloadTtl), s3_redirect_ttl_seconds: Number(redirectTtl), download_delivery_mode: deliveryMode, reason: reason.trim() }) }); await loadDetail(); return updated; })}>{t('Save policy')}</Button></div></> : null}
      {tab === 'MCP / OAuth' && detail ? <><Field id="oauth-client-name" label={t('MCP client name')} value={oauthName} onChange={setOauthName}/><Field id="oauth-redirects" label={t('Redirect URIs, comma separated')} value={redirectUris} onChange={setRedirectUris} wide/><ScopePicker catalog={catalog} scopes={oauthScopes} setScopes={setOauthScopes} allowedScopes={readOnly ? viewerCredentialScopes.filter((scope) => detail.permissions.includes(scope)) : detail.permissions} t={t}/><Field id="oauth-reason" label={t('Reason')} value={reason} onChange={setReason} wide required/><div className="form-actions"><Button readOnlySafe disabled={oauthScopes.length === 0} onClick={() => void run(async () => { const created = await api(`/open-platform/applications/${encodeURIComponent(applicationId)}/oauth-clients`, { method: 'POST', body: JSON.stringify({ name: oauthName.trim(), redirect_uris: redirectUris.split(',').map((value) => value.trim()).filter(Boolean), scopes: oauthScopes, reason: reason.trim() }) }); await loadOAuthClients(); return created; })}>{t('Create MCP OAuth client')}</Button><Button readOnlySafe kind="secondary" onClick={() => void run(() => loadOAuthClients())}>{t('Refresh OAuth clients')}</Button></div><div className="section-divider field-wide"><span>{t('OAuth / MCP clients')}</span></div><div className="field-wide"><DataTable data={oauthClients} t={t}/></div><div className="impact-note field-wide"><strong>{t('Remote MCP')}</strong><p><code>{location.origin}/mcp</code></p><p>{t('Remote MCP uses Authorization Code + PKCE and an audience-bound short-lived OAuth token. API tokens are rejected.')}</p></div><div className="impact-note field-wide"><strong>{t('stdio MCP')}</strong><p><code>VOICECAN_DEVICE_SERVER_URL={location.origin} VOICECAN_APPLICATION_TOKEN=*** voicecan-device-mcp stdio</code></p></div></> : null}
      {tab === 'Webhooks' && detail ? <>
        <Field id="application-webhook-url" label={t('HTTP or HTTPS endpoint URL')} hint={t('Loopback HTTP is allowed. Other private-network addresses require private Webhooks to be enabled on the server.')} value={webhookUrl} onChange={setWebhookUrl} type="url" wide required/>
        <MultiChoicePicker legend={t('Event types')} hint={t('Choose the events to deliver. No selection means all supported events.')} options={webhookEventTypeOptions.map((value) => ({ value, label: t(value), description: value }))} selected={webhookEventTypes} setSelected={setWebhookEventTypes} t={t}/>
        <MultiChoicePicker legend={t('Devices')} hint={t('Choose devices from this Application group. No selection means all devices.')} options={webhookDevices.map((device) => ({ value: String(device.id), label: displayDemoName(device.id, String(device.display_name ?? device.sn ?? t('Unnamed resource')), t), description: [device.display_name ? device.sn : null, device.model, device.online === undefined ? null : t(device.online ? 'Online' : 'Offline')].filter(Boolean).map(String).join(' · ') }))} selected={webhookDeviceIds} setSelected={setWebhookDeviceIds} t={t}/>
        <MultiChoicePicker legend={t('Recording attributes')} hint={t('Choose recording attributes to deliver. No selection means all attributes.')} options={webhookAttributeOptions.map((value) => ({ value, label: t('Attribute {value}', { value }) }))} selected={webhookAttributes} setSelected={setWebhookAttributes} t={t}/>
        <Field id="webhook-reason" label={t('Reason')} value={reason} onChange={setReason} wide required/>
        <div className="form-actions"><Button disabled={!webhookUrl.trim() || !reason.trim()} onClick={() => void run(async () => { const created = await api(`/open-platform/applications/${encodeURIComponent(applicationId)}/webhooks`, { method: 'POST', body: JSON.stringify({ url: webhookUrl.trim(), event_types: webhookEventTypes, device_ids: webhookDeviceIds, attributes: webhookAttributes.map(Number), reason: reason.trim() }) }); await loadDetail(); return created; })}>{t('Create webhook')}</Button></div>
        <div className="section-divider field-wide"><span>{t('Manage an existing webhook')}</span></div>
        <Field id="application-webhook-id" label={t('Webhook')} value={webhookId} onChange={setWebhookId} options={detail.webhooks.map((endpoint) => ({ value: endpoint.id, label: endpoint.url }))}/>
        <Field id="webhook-delivery-id" label={t('Dead or canceled delivery ID')} value={webhookDeliveryId} onChange={setWebhookDeliveryId}/>
        <Field id="webhook-backfill-from" label={t('Backfill from ISO time (optional)')} value={backfillFrom} onChange={setBackfillFrom}/>
        <Field id="webhook-backfill-to" label={t('Backfill to ISO time (optional)')} value={backfillTo} onChange={setBackfillTo}/>
        <div className="form-actions"><Button kind="secondary" disabled={!webhookId || !reason.trim()} onClick={() => void run(async () => { const updated = await api(`/open-platform/applications/${encodeURIComponent(applicationId)}/webhooks/${encodeURIComponent(webhookId)}`, { method: 'PATCH', body: JSON.stringify({ event_types: webhookEventTypes, device_ids: webhookDeviceIds, attributes: webhookAttributes.map(Number), reason: reason.trim() }) }); await loadDetail(); return updated; })}>{t('Save filter')}</Button><Button kind="secondary" disabled={!webhookId || !reason.trim()} onClick={() => void run(() => api(`/open-platform/applications/${encodeURIComponent(applicationId)}/webhooks/${encodeURIComponent(webhookId)}/test`, { method: 'POST', body: JSON.stringify({ reason: reason.trim() }) }))}>{t('Send test')}</Button><Button readOnlySafe kind="secondary" disabled={!webhookId} onClick={() => void run(() => api(`/open-platform/applications/${encodeURIComponent(applicationId)}/webhooks/${encodeURIComponent(webhookId)}/deliveries`))}>{t('Inspect deliveries')}</Button><Button kind="secondary" disabled={!webhookDeliveryId || !reason.trim()} onClick={() => void run(() => api(`/open-platform/applications/${encodeURIComponent(applicationId)}/webhook-deliveries/${encodeURIComponent(webhookDeliveryId)}/replay`, { method: 'POST', body: JSON.stringify({ reason: reason.trim() }) }))}>{t('Replay delivery')}</Button><Button kind="secondary" disabled={!webhookId} onClick={() => void run(async () => { const preview = await api<{ resource_version: string; confirmation_token: string }>(`/open-platform/applications/${encodeURIComponent(applicationId)}/webhooks/${encodeURIComponent(webhookId)}/backfill-preview`, { method: 'POST', body: JSON.stringify({ ...(backfillFrom ? { from_created_at: backfillFrom } : {}), ...(backfillTo ? { to_created_at: backfillTo } : {}), event_types: webhookEventTypes }) }); setBackfillPreview(preview); return preview; })}>{t('Preview backfill')}</Button><Button kind="secondary" disabled={!backfillPreview || !reason.trim()} onClick={() => void run(() => api(`/open-platform/applications/${encodeURIComponent(applicationId)}/webhooks/${encodeURIComponent(webhookId)}/backfill`, { method: 'POST', body: JSON.stringify({ ...(backfillFrom ? { from_created_at: backfillFrom } : {}), ...(backfillTo ? { to_created_at: backfillTo } : {}), event_types: webhookEventTypes, resource_version: backfillPreview?.resource_version, confirmation_token: backfillPreview?.confirmation_token, reason: reason.trim() }) }))}>{t('Confirm backfill')}</Button><Button kind="secondary" disabled={!webhookId || !reason.trim()} onClick={() => void run(async () => { const updated = await api('/open-platform/applications/' + encodeURIComponent(applicationId) + '/webhooks/' + encodeURIComponent(webhookId) + '/rotate-secret', { method: 'POST', body: JSON.stringify({ reason: reason.trim() }) }); await loadDetail(); return updated; })}>{t('Rotate secret')}</Button><Button kind="danger" disabled={!webhookId || !reason.trim()} onClick={() => void run(async () => { const disabled = await api('/open-platform/applications/' + encodeURIComponent(applicationId) + '/webhooks/' + encodeURIComponent(webhookId), { method: 'DELETE', body: JSON.stringify({ reason: reason.trim() }) }); await loadDetail(); return disabled; })}>{t('Disable endpoint')}</Button></div>
        <div className="field-wide"><DataTable data={detail.webhooks} t={t}/></div>
      </> : null}
      {tab === 'Usage and audit' && detail ? <div className="field-wide usage-audit"><UsagePanel id={applicationId} t={t}/></div> : null}
      {tab !== 'Create application' && !applicationId ? <div className="impact-note field-wide"><strong>{t('Select an Application')}</strong><p>{t('Choose an Application to manage its complete control-plane configuration.')}</p></div> : null}
    </form></div>
  </div>;
}
