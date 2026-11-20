import { BindingHistory } from './binding-history.js';
import { useContext, useEffect, useRef, useState } from 'react';
import type { ReactNode } from 'react';
import { supportsLocalWebBluetooth } from '@voicecan/device-connect-web';
import { api, errorMessage } from './api.js';
import { EmbeddedDeviceProvisioner, RemoteDeviceProvisioner } from './device-integration.js';
import type { StartRemoteProvisioning } from './device-integration.js';
import { errorCopy, LocaleContext, type Locale } from './i18n.js';
import { Button, ReadOnlyActions, collectionOf, DataTable, Field, FlowHeader, formatLocalDateTime, Icon, ResourcePicker, Stepper } from './ui.js';
import type { DeviceWsCandidate, Translate } from './ui.js';
import { NativeHandoffPanel } from './native-handoff-panel.js';
import { BindingPreparation, BindingServerIssue } from './binding-preparation.js';
import { bindingBrowserRequest } from './binding-browser-session.js';
import { bindingIntentPollMs, nextBindingPollDelay, webBindingStep } from './binding-preparation-state.js';
import { newBindingPathUrl } from './navigation.js';
import { AdvancedApplicationWorkspace, OnlineApiPage, OpenPlatformWorkspace } from './open-platform-workspace.js';

export type View = 'overview' | 'devices' | 'files' | 'provision' | 'groups' | 'users' | 'open-platform' | 'online-api' | 'connection-management' | 'open-platform-overview' | 'permission-catalog' | 'oauth-clients' | 'call-logs' | 'download-grants' | 'security-alerts' | 'events' | 'inspector' | 'storage' | 'audit' | 'profile';

export const labels: Record<View, string> = {
  profile: 'Personal information',
  'online-api': 'Online API',
  overview: 'Overview', devices: 'Devices', files: 'Recording files', provision: 'Bind device', groups: 'Groups', users: 'Users', 'open-platform': 'AI connections', 'connection-management': 'Custom links', 'open-platform-overview': 'Open platform overview', 'permission-catalog': 'Permission catalog', 'oauth-clients': 'OAuth / MCP clients', 'call-logs': 'API and MCP call logs', 'download-grants': 'Temporary download grants', 'security-alerts': 'Security alerts', events: 'Events', inspector: 'Delivery inspector', storage: 'Storage', audit: 'Audit log',
};

export const navGroups: readonly { label: string; items: readonly View[] }[] = [
  { label: 'Workspace', items: ['overview', 'devices', 'open-platform'] },
  { label: 'Organization', items: ['groups', 'users'] },
  { label: 'Open platform', items: ['open-platform-overview', 'permission-catalog', 'oauth-clients', 'call-logs', 'download-grants', 'security-alerts'] },
  { label: 'Operations', items: ['events', 'inspector', 'storage', 'audit'] },
];

function deviceConnectUrl(): string {
  const configured = document.querySelector<HTMLMetaElement>('meta[name="voicecan-connect-url"]')?.content.trim();
  return configured && configured !== '__VOICECAN_CONNECT_URL__' ? configured : 'https://connect.voice-can.com/';
}

export const resourcePaths: Partial<Record<View, string>> = {
  events: '/events?limit=20', audit: '/audit-logs',
  'open-platform-overview': '/open-platform/overview', 'permission-catalog': '/open-platform/permission-catalog', 'oauth-clients': '/open-platform/oauth-clients', 'call-logs': '/open-platform/call-logs', 'download-grants': '/open-platform/download-grants',
};

type Runner = <T>(operation: () => Promise<T>) => Promise<T | undefined>;

function Tabs({ options, value, onChange, t }: { options: readonly string[]; value: string; onChange: (value: string) => void; t: Translate }) {
  return <div className="operation-tabs" role="tablist">{options.map((option) => <button type="button" role="tab" aria-selected={value === option} className={value === option ? 'active' : undefined} key={option} onClick={() => onChange(option)}>{t(option)}</button>)}</div>;
}

function Actions({ children }: { children: ReactNode }) { return <div className="form-actions">{children}</div>; }

function WorkspaceContent({ view, t, run, locale, onNavigateDevice, canExportBackup, headerActions, isSystemAdmin, isGroupAdmin, readOnly = false }: { view: View; t: Translate; run: Runner; locale: Locale; onNavigateDevice: (deviceId: string) => void; canExportBackup: boolean; headerActions: HTMLElement | null; isSystemAdmin: boolean; isGroupAdmin: boolean; readOnly?: boolean }) {
  if (readOnly && (view === 'groups' || view === 'users')) return <ReadOnlyDirectory view={view} t={t}/>;
  if (readOnly && view === 'provision') return <BindingPreview t={t}/>;
  if (view === 'open-platform') return <OpenPlatformWorkspace t={t} canConfigure={Boolean(isSystemAdmin || isGroupAdmin) && !readOnly}/>;
  if (view === 'online-api') return <OnlineApiPage t={t} canConfigure={Boolean(isSystemAdmin || isGroupAdmin) && !readOnly}/>;
  if (view === 'connection-management') return <AdvancedApplicationWorkspace t={t} run={run} initialTab="Overview" initialGroupId="" readOnly={readOnly}/>;
  if (view === 'groups') return isSystemAdmin || isGroupAdmin ? <GroupsWorkspace t={t} run={run} isSystemAdmin={isSystemAdmin}/> : <div className="inline-alert inline-alert-error">{t('Group Administrator access is required.')}</div>;
  if (view === 'users') return isSystemAdmin ? <UsersWorkspace t={t} run={run} /> : <div className="inline-alert inline-alert-error">{t('System Administrator access is required.')}</div>;
  if (view === 'provision') return <ProvisionWorkspace headerActions={headerActions} t={t} run={run} locale={locale} onNavigateDevice={onNavigateDevice} canExportBackup={canExportBackup} />;
  if (view === 'inspector') return <InspectorWorkspace t={t} run={run} />;
  if (view === 'storage') return <StorageWorkspace t={t} run={run} />;
  if (view === 'security-alerts') return <SecurityAlertsWorkspace t={t} run={run} />;
  return null;
}

export function AdminWorkspace(props: Parameters<typeof WorkspaceContent>[0]) {
  return <ReadOnlyActions.Provider value={props.readOnly ? props.t('Read-only access: only read-only API credentials and OAuth connections can be created.') : null}><WorkspaceContent {...props}/></ReadOnlyActions.Provider>;
}

function ReadOnlyDirectory({ view, t }: { view: 'groups' | 'users'; t: Translate }) {
  const [data, setData] = useState<unknown>();
  const [members, setMembers] = useState<unknown>();
  const [error, setError] = useState('');
  useEffect(() => {
    let active = true;
    void api(view === 'groups' ? '/user-groups' : '/users').then(async (value) => {
      if (!active) return;
      setData(value);
      const group = collectionOf(value)[0];
      if (view === 'groups' && group) {
        const rows = await api(`/user-groups/${encodeURIComponent(String(group.id))}/members`);
        if (active) setMembers(rows);
      }
    }).catch((cause) => { if (active) setError(errorMessage(cause)); });
    return () => { active = false; };
  }, [view]);
  return <div className="operation-layout">{error ? <p role="alert" className="inline-alert inline-alert-error">{t(errorCopy(error))}</p> : null}<section className="content-card"><p>{t('Only active members of your own group are visible. Access changes require an administrator.')}</p><DataTable data={data} t={t}/></section>{view === 'groups' ? <section className="content-card"><h2>{t('Manage members')}</h2><DataTable data={members} t={t}/><Button disabled>{t('Save member role')}</Button></section> : null}</div>;
}

function BindingPreview({ t }: { t: Translate }) {
  const [step, setStep] = useState(0);
  const steps = ['Select device', 'Configure Wi-Fi', 'Confirm connection', 'Device connected'];
  const descriptions = [
    'Choose Web Bluetooth or the native app to discover a nearby recorder and confirm its identity.',
    'Choose an existing network or provide Wi-Fi settings over the local Bluetooth connection.',
    'The server confirms device ownership and the authenticated device connection before completing binding.',
    'Open device details to inspect status, recording controls, synchronization and firmware management.',
  ];
  return <div className="flow-layout"><FlowHeader eyebrow={t('Bind device')} title={t('Device binding preview')} description={t('Explore the binding steps without connecting hardware or creating a provisioning session.')} icon="provision"/><Stepper steps={steps} current={step} t={t}/><section className="operation-card"><Tabs options={steps} value={steps[step]!} onChange={(value) => setStep(steps.indexOf(value))} t={t}/><h2>{t(steps[step]!)}</h2><p>{t(descriptions[step]!)}</p><div className="form-actions"><Button readOnlySafe kind="secondary" disabled={step === 0} onClick={() => setStep(step - 1)}>{t('Previous')}</Button><Button readOnlySafe disabled={step === steps.length - 1} onClick={() => setStep(step + 1)}>{t('Next')}</Button><Button disabled>{t('Bind device')}</Button></div></section></div>;
}

type SecurityAlert = Record<string, unknown> & { id: string; application_id?: string | null; severity?: string; code?: string; status?: string; details_json?: string; created_at?: string; resolved_at?: string | null };
type SecurityAlertSummary = { security_alerts?: { open?: number; critical?: number } };
function alertDetails(value: unknown, t: Translate): string {
  if (typeof value !== 'string' || !value) return '—';
  try {
    const parsed = JSON.parse(value) as Record<string, unknown>;
    return Object.entries(parsed).map(([key, item]) => {
      const valueText = typeof item === 'boolean' ? t(item ? 'Yes' : 'No') : t(String(item));
      return `${t(key.replaceAll('_', ' '))} · ${valueText}`;
    }).join(' · ');
  } catch { return ''; }
}
function alertSeverityClass(severity: unknown): string {
  return severity === 'critical' ? 'status-failed' : severity === 'warning' ? 'status-warning' : 'status-pending';
}
function SecurityAlertsWorkspace({ t, run }: { t: Translate; run: Runner }) {
  const locale = useContext(LocaleContext);
  const [alerts, setAlerts] = useState<SecurityAlert[]>([]);
  const [summary, setSummary] = useState<SecurityAlertSummary>();
  const [reason, setReason] = useState<string>();
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState<{ message: string; count?: number }>();
  const load = async (): Promise<void> => {
    setLoading(true);
    try {
      const [rows, overview] = await Promise.all([
        api('/open-platform/security-alerts'),
        api<SecurityAlertSummary>('/open-platform/overview'),
      ]);
      setAlerts(collectionOf(rows).map((row) => ({ ...row } as SecurityAlert)));
      setSummary(overview);
      setError('');
    } catch (cause) { setError(errorMessage(cause)); }
    finally { setLoading(false); }
  };
  useEffect(() => { void load(); }, []);
  const open = summary?.security_alerts?.open;
  const resolutionReason = (): string => reason?.trim() || t('Reviewed open platform security alert.');
  const resolveOne = async (alert: SecurityAlert): Promise<void> => {
    setNotice(undefined);
    const result = await run(() => api(`/open-platform/security-alerts/${encodeURIComponent(String(alert.id))}/resolve`, { method: 'POST', body: JSON.stringify({ reason: resolutionReason() }) }));
    if (result !== undefined) { setNotice({ message: 'Security alert resolved.' }); await load(); }
  };
  const resolveAll = async (): Promise<void> => {
    if (!globalThis.confirm(t('Resolve all open security alerts? This cannot be undone.'))) return;
    setNotice(undefined);
    const result = await run(() => api<{ resolved: number }>('/open-platform/security-alerts/resolve-all', { method: 'POST', body: JSON.stringify({ reason: resolutionReason() }) }));
    if (result !== undefined) { setNotice({ message: '{count} security alerts resolved.', count: result.resolved }); await load(); }
  };
  return <div className="security-alerts-workspace">
    <section className="operation-card">
      <div className="settings-intro"><span className="settings-mark"><Icon name="shield" size={20}/></span><div><h2>{t('Bulk resolution')}</h2><p>{t('Resolve open alerts with an auditable reason. The alert history is retained.')}</p></div></div>
      <form className="form-grid" onSubmit={(event) => event.preventDefault()}>
        <Field id="security-alert-reason" label={t('Resolution reason')} value={reason ?? t('Reviewed open platform security alert.')} onChange={setReason} wide required/>
        <div className="form-actions"><Button icon="check" disabled={!open} onClick={() => void resolveAll()}>{t('Resolve all open alerts')}</Button></div>
      </form>
      {notice ? <p role="status" className="inline-alert inline-alert-success">{t(notice.message, { count: notice.count ?? 0 })}</p> : null}
    </section>
    <section className="content-card">
      <header className="fleet-heading"><div><p>{t('{count} open alerts', { count: open ?? 0 })}</p></div><Button readOnlySafe kind="ghost" icon="refresh" disabled={loading} onClick={() => void load()}>{t('Refresh')}</Button></header>
      {error ? <div className="inline-alert inline-alert-error" role="alert"><p>{t(errorCopy(error))}</p><Button readOnlySafe kind="secondary" onClick={() => void load()}>{t('Try again')}</Button></div> : null}
      {loading && !alerts.length ? <div className="loading-panel" role="status"><span className="spinner"/><span>{t('Loading security alerts…')}</span></div> : alerts.length ? <div className="fleet-table-wrap"><table className="data-table security-alert-table"><thead><tr>{['Severity','Code','Application','Created','Status','Actions'].map((label) => <th key={label}>{t(label)}</th>)}</tr></thead><tbody>{alerts.map((alert) => <tr key={String(alert.id)}>
        <td data-label={t('Severity')}><span className={`status-pill ${alertSeverityClass(alert.severity)}`}>{t(String(alert.severity ?? 'warning'))}</span></td>
        <td data-label={t('Code')}><strong>{String(alert.code ?? '—')}</strong><small className="security-alert-details">{alertDetails(alert.details_json, t)}</small></td>
        <td data-label={t('Application')}>{String(alert.application_id ?? '—')}</td>
        <td data-label={t('Created')}>{formatLocalDateTime(alert.created_at, locale)}</td>
        <td data-label={t('Status')}><span className={`status-pill ${alert.status === 'open' ? 'status-failed' : 'status-ready'}`}>{t(String(alert.status ?? '—'))}</span></td>
        <td data-label={t('Actions')}>{alert.status === 'open' ? <Button kind="secondary" onClick={() => void resolveOne(alert)}>{t('Resolve')}</Button> : <span>{formatLocalDateTime(alert.resolved_at, locale)}</span>}</td>
      </tr>)}</tbody></table></div> : <div className="empty-state"><h3>{t('No security alerts')}</h3><p>{t('Open platform activity has not raised any alerts.')}</p></div>}
    </section>
  </div>;
}

function GroupsWorkspace({ t, run, isSystemAdmin }: { t: Translate; run: Runner; isSystemAdmin: boolean }) {
  const actions = isSystemAdmin ? ['Create group', 'Update group', 'Manage members', 'Transfer administrator'] : ['Manage members', 'Transfer administrator'];
  const [action, setAction] = useState(isSystemAdmin ? 'Create group' : 'Manage members');
  const [groupId, setGroupId] = useState('');
  const [userId, setUserId] = useState('');
  const [name, setName] = useState('');
  const [status, setStatus] = useState('active');
  const [membershipRole, setMembershipRole] = useState('member');
  const [reason, setReason] = useState('');
  return <div className="operation-layout"><Tabs options={actions} value={action} onChange={setAction} t={t}/><div className="operation-card"><form className="form-grid" onSubmit={(event) => event.preventDefault()}>
    {isSystemAdmin && action === 'Create group' ? <><Field id="group-name" label={t('Group name')} value={name} onChange={setName} required/><ResourcePicker id="group-admin-user" label={t('Initial Group Admin')} endpoint="/users" value={userId} onChange={setUserId} t={t} required/><Actions><Button id="create-group" icon="group" onClick={() => void run(() => api('/user-groups', { method: 'POST', body: JSON.stringify({ name: name.trim(), group_admin_user_id: userId }) }))}>{t('Create group')}</Button></Actions></> : null}
    {isSystemAdmin && action === 'Update group' ? <><ResourcePicker id="group-id" label={t('Group')} endpoint="/user-groups" value={groupId} onChange={setGroupId} t={t} required/><Field id="group-name" label={t('New group name')} value={name} onChange={setName}/><Field id="group-status" label={t('Status')} value={status} onChange={setStatus} options={[{ value: 'active', label: t('active') }, { value: 'archived', label: t('archived') }]}/><Actions><Button id="update-group" onClick={() => void run(() => api(`/user-groups/${encodeURIComponent(groupId)}`, { method: 'PATCH', body: JSON.stringify({ ...(name.trim() ? { name: name.trim() } : {}), status }) }))}>{t('Update group')}</Button></Actions></> : null}
    {action === 'Manage members' ? <><ResourcePicker id="group-id" label={t('Group')} endpoint="/user-groups" value={groupId} onChange={setGroupId} t={t} required/><ResourcePicker id="group-member-user" label={t('User')} endpoint="/users" value={userId} onChange={setUserId} t={t} required/><Field id="membership-role" label={t('Group role')} value={membershipRole} onChange={setMembershipRole} options={[{ value: 'member', label: t('member') }, { value: 'viewer', label: t('viewer') }]}/><Actions><Button id="add-member" onClick={() => void run(() => api(`/user-groups/${encodeURIComponent(groupId)}/members`, { method: 'PUT', body: JSON.stringify({ user_id: userId, role: membershipRole }) }))}>{t('Save member role')}</Button><Button id="remove-member" kind="danger" onClick={() => { if (globalThis.confirm(t('Remove this member from the group?'))) void run(() => api(`/user-groups/${encodeURIComponent(groupId)}/members/${encodeURIComponent(userId)}`, { method: 'DELETE', body: '{}' })); }}>{t('Remove member')}</Button></Actions></> : null}
    {action === 'Transfer administrator' ? <><ResourcePicker id="group-id" label={t('Group')} endpoint="/user-groups" value={groupId} onChange={setGroupId} t={t} required/><ResourcePicker id="group-member-user" label={t('New Group Admin')} endpoint="/users" value={userId} onChange={setUserId} t={t} required/><Field id="group-transfer-reason" label={t('Transfer reason')} value={reason} onChange={setReason} wide required/><div className="impact-note field-wide"><strong>{t('High-impact operation')}</strong><p>{t('The selected user will become the new Group Admin. This action is recorded in the audit log.')}</p></div><Actions><Button id="transfer-group-admin" kind="danger" onClick={() => { if (globalThis.confirm(t('Transfer Group Admin now?'))) void run(() => api(`/user-groups/${encodeURIComponent(groupId)}/transfer-admin`, { method: 'POST', body: JSON.stringify({ user_id: userId, reason: reason.trim() }) })); }}>{t('Transfer Group Admin')}</Button></Actions></> : null}
  </form></div><Button id="list-groups" kind="ghost" icon="refresh" onClick={() => void run(() => api('/user-groups'))}>{t('Refresh groups')}</Button></div>;
}

function UsersWorkspace({ t, run }: { t: Translate; run: Runner }) {
  const [action, setAction] = useState('Create user');
  const [userId, setUserId] = useState('');
  const [username, setUsername] = useState('');
  const [displayName, setDisplayName] = useState('');
  const [password, setPassword] = useState('');
  const [role, setRole] = useState('user');
  const [disabled, setDisabled] = useState('false');
  const [reason, setReason] = useState('');
  const [users, setUsers] = useState<unknown>();
  const [listError, setListError] = useState('');
  const usersLoadSequence = useRef(0);
  const roleOptions = [{ value: 'user', label: t('user') }, { value: 'system_admin', label: t('system admin') }];
  const refreshUsers = async (): Promise<void> => {
    const sequence = ++usersLoadSequence.current;
    try { const nextUsers = await api('/users'); if (sequence !== usersLoadSequence.current) return; setUsers(nextUsers); setListError(''); }
    catch (cause) { if (sequence === usersLoadSequence.current) setListError(errorMessage(cause)); }
  };
  const mutate = async (operation: () => Promise<unknown>): Promise<void> => { const response = await run(operation); if (response !== undefined) await refreshUsers(); };
  useEffect(() => { void refreshUsers(); return () => { ++usersLoadSequence.current; }; }, []);
  return <div className="operation-layout users-workspace"><Tabs options={['Create user', 'Update access', 'Reset password']} value={action} onChange={setAction} t={t}/><div className="operation-card"><form className="form-grid" onSubmit={(event) => event.preventDefault()}>
    {action === 'Create user' ? <><Field id="user-name" label={t('Username')} value={username} onChange={setUsername} required/><Field id="user-display" label={t('Display name')} value={displayName} onChange={setDisplayName}/><Field id="user-password" label={t('Initial password')} hint={t('Use at least 12 characters.')} value={password} onChange={setPassword} type="password" minLength={12} maxLength={256} required/><Field id="user-role" label={t('Role')} value={role} onChange={setRole} options={roleOptions}/><Actions><Button id="create-user" disabled={!username.trim() || password.length < 12} onClick={() => void mutate(async () => { const response = await api('/users', { method: 'POST', body: JSON.stringify({ username: username.trim(), display_name: displayName.trim(), password, role }) }); setPassword(''); return response; })}>{t('Create user')}</Button></Actions></> : null}
    {action === 'Update access' ? <><ResourcePicker id="user-id" label={t('User')} endpoint="/users" value={userId} onChange={setUserId} t={t} required/><Field id="user-display" label={t('Display name')} value={displayName} onChange={setDisplayName}/><Field id="user-role" label={t('Role')} value={role} onChange={setRole} options={roleOptions}/><Field id="user-disabled" label={t('Disabled')} value={disabled} onChange={setDisabled} options={[{ value: 'false', label: t('false') }, { value: 'true', label: t('true') }]}/><Field id="user-reason" label={t('Change reason')} value={reason} onChange={setReason} wide required/><Actions><Button id="update-user" onClick={() => void mutate(() => api(`/users/${encodeURIComponent(userId)}`, { method: 'PATCH', body: JSON.stringify({ role, disabled: disabled === 'true', display_name: displayName.trim(), reason: reason.trim() }) }))}>{t('Update role/status')}</Button><Button id="delete-user" kind="danger" onClick={() => { if (globalThis.confirm(t('Delete this user?'))) void mutate(() => api(`/users/${encodeURIComponent(userId)}`, { method: 'DELETE', body: '{}' })); }}>{t('Delete user')}</Button></Actions></> : null}
    {action === 'Reset password' ? <><ResourcePicker id="user-id" label={t('User')} endpoint="/users" value={userId} onChange={setUserId} t={t} required/><Field id="user-password" label={t('New password')} hint={t('Use at least 12 characters.')} value={password} onChange={setPassword} type="password" minLength={12} maxLength={256} wide required/><Actions><Button id="set-user-password" disabled={!userId || password.length < 12} onClick={() => void mutate(async () => { const response = await api(`/users/${encodeURIComponent(userId)}/password`, { method: 'PUT', body: JSON.stringify({ password }) }); setPassword(''); return response; })}>{t('Set password')}</Button></Actions></> : null}
  </form></div><section className="content-card user-list-card"><header><div><p className="eyebrow">{t('Organization')}</p><h2>{t('User list')}</h2></div><Button id="list-users" kind="ghost" icon="refresh" onClick={() => void refreshUsers()}>{t('Refresh users')}</Button></header>{listError ? <div className="inline-alert inline-alert-error">{t(errorCopy(listError))}</div> : <DataTable data={users} t={t} pageSize={10}/>}</section></div>;
}

function ProvisionWorkspace({ t, run, locale, onNavigateDevice, canExportBackup, headerActions }: { t: Translate; run: Runner; locale: Locale; onNavigateDevice: (deviceId: string) => void; canExportBackup: boolean; headerActions: HTMLElement | null }) {
  type BindingIntent = { id: string; group_id: string; expected_sn?: string | null; display_name?: string | null; ble_service_uuid: string; device_ws_url: string; network_mode: 'existing' | 'ask'; provisioning_session_id?: string | null; device_id?: string | null; status: string; failure_code?: string | null; expires_at: string };
  const initialIntentId = new URLSearchParams(globalThis.location.search).get('binding_intent') ?? '';
  const [bindingIntentId, setBindingIntentId] = useState(initialIntentId);
  const reviewAddress = !bindingIntentId && new URLSearchParams(globalThis.location.search).get('binding_address_review') === '1';
  const [nativeExecutor, setNativeExecutor] = useState(false);
  const [bindingPath, setBindingPath] = useState<'web' | 'app'>(() => new URLSearchParams(globalThis.location.search).get('binding_path') === 'app' ? 'app' : 'web');
  const appPath = nativeExecutor || bindingPath === 'app';
  const [pathCommitted, setPathCommitted] = useState(() => Boolean(initialIntentId) || new URLSearchParams(globalThis.location.search).get('binding_path_locked') === '1');
  const [creatingNative, setCreatingNative] = useState(false);
  const pathLocked = pathCommitted || Boolean(bindingIntentId) || nativeExecutor;
  const commitPath = (path: 'web' | 'app'): void => {
    setPathCommitted(true);
    const url = new URL(globalThis.location.href);
    url.searchParams.set('binding_path', path); url.searchParams.set('binding_path_locked', '1');
    globalThis.history.replaceState(globalThis.history.state, '', url);
  };
  const choosePath = (path: 'web' | 'app'): void => {
    if (creatingNative || path === (appPath ? 'app' : 'web')) return;
    if (pathLocked) {
      globalThis.location.assign(newBindingPathUrl(globalThis.location.href, path).href);
      return;
    }
    setBindingPath(path);
  };
  const [networkMode, setNetworkMode] = useState<'ask' | 'existing'>('ask');
  const [bindingIntent, setBindingIntent] = useState<BindingIntent>();
  const [groupId, setGroupId] = useState('');
  const [serial, setSerial] = useState('');
  const [deviceWsOverride, setDeviceWsOverride] = useState<string>();
  const [bleServiceUuid, setBleServiceUuid] = useState('');
  const [settingsAttempt, setSettingsAttempt] = useState(0);
  type DeviceAccess = { ble_service_uuid: string; preferred_device_ws_url: string; device_ws_urls: DeviceWsCandidate[]; device_ws_issue: string | null };
  const selectedAddress = (bindingIntent?.device_ws_url ?? deviceWsOverride ?? '').trim();
  const [addressCheck, setAddressCheck] = useState<{ address: string; attempt: number; settings?: DeviceAccess }>();
  const currentCheck = addressCheck?.address === selectedAddress && addressCheck.attempt === settingsAttempt ? addressCheck : undefined;
  const deviceWsUrl = bindingIntent?.device_ws_url ?? deviceWsOverride ?? currentCheck?.settings?.preferred_device_ws_url ?? '';
  const deviceWsCandidates = addressCheck?.settings?.device_ws_urls ?? [];
  const settingsError = Boolean(currentCheck && !currentCheck.settings);
  const addressIssue = currentCheck?.settings?.device_ws_issue;
  const [started, setStarted] = useState(false);
  const [connectorReady, setConnectorReady] = useState(false);
  const [deviceStep, setDeviceStep] = useState(0);
  // Effect-scoped polling callbacks capture the render they were created in, so
  // read the live step through a ref instead of the stale closure value.
  const deviceStepRef = useRef(deviceStep);
  useEffect(() => { deviceStepRef.current = deviceStep; }, [deviceStep]);
  const startConnector = useRef<((createGrant: () => Promise<{ provisioning_token: string; expires_at: string }>) => Promise<void>) | undefined>(undefined);
  const localBluetooth = supportsLocalWebBluetooth();
  const connectorUrl = deviceConnectUrl();
  const startRemoteConnector = useRef<StartRemoteProvisioning | undefined>(undefined);
  useEffect(() => {
    let active = true;
    const request = () => {
      const options = selectedAddress ? { method: 'POST', body: JSON.stringify({ device_ws_url: selectedAddress }) } : undefined;
      void api<DeviceAccess>('/settings/device-access', options).then((settings) => {
        if (!active) return;
        setBleServiceUuid(settings.ble_service_uuid);
        setAddressCheck({ address: selectedAddress, attempt: settingsAttempt, settings });
      }, () => { if (active) setAddressCheck({ address: selectedAddress, attempt: settingsAttempt }); });
    };
    const timer = globalThis.setTimeout(request, selectedAddress ? 250 : 0);
    return () => { active = false; globalThis.clearTimeout(timer); };
  }, [selectedAddress, settingsAttempt]);
  useEffect(() => {
    if (!bindingIntentId) return;
    let active = true; let timer: ReturnType<typeof globalThis.setTimeout> | undefined; let delay = bindingIntentPollMs;
    const schedule = (failed: boolean): void => {
      delay = nextBindingPollDelay(delay, failed);
      timer = globalThis.setTimeout(() => void loadIntent(), delay);
    };
    const applyIntent = (intent: BindingIntent): void => {
      if (!active) return;
      setBindingIntent(intent); setBleServiceUuid(intent.ble_service_uuid); setGroupId(intent.group_id); setSerial(intent.expected_sn ?? '');
      if (intent.status === 'completed' && intent.device_id) {
        setDeviceStep(3);   // the dialog stays open for Continue, but every step is done
        return;
      }
      if (['pending', 'user_action', 'ble_selected', 'claimed', 'configured', 'failed', 'expired'].includes(intent.status)) schedule(false);
    };
    const loadIntent = async (): Promise<void> => {
      try { applyIntent(await bindingBrowserRequest<BindingIntent>(api, bindingIntentId, 'browser')); }
      catch (error) { if (active) { reportError(error); schedule(true); } }
    };
    const fragment = new URLSearchParams(globalThis.location.hash.slice(1)); const launchToken = fragment.get('launch');
    if (launchToken) {
      fragment.delete('launch'); const clean = new URL(globalThis.location.href); clean.hash = fragment.toString(); globalThis.history.replaceState(globalThis.history.state, '', clean);
      void api<BindingIntent>('/binding-intents/exchange', { method: 'POST', body: JSON.stringify({ launch_token: launchToken }) }).then(applyIntent, reportError);
    } else void loadIntent().catch(reportError);
    return () => { active = false; if (timer !== undefined) globalThis.clearTimeout(timer); };
  }, [bindingIntentId]);
  // App callbacks omit the local path selector; restore their existing executor view.
  useEffect(() => {
    if (!bindingIntent?.id || new URLSearchParams(globalThis.location.search).has('binding_path')) return;
    let active = true;
    void api<{ handoffs: { status: string }[] }>(`/binding-intents/${encodeURIComponent(bindingIntent.id)}/native-handoffs`).then(result => {
      if (active && !new URLSearchParams(globalThis.location.search).has('binding_path') && result.handoffs.some(item => ['exchanged', 'approved'].includes(item.status))) setBindingPath('app');
    }, () => undefined);
    return () => { active = false; };
  }, [bindingIntent?.id]);
  const createGrant = async (): Promise<{ expires_at: string; provisioning_token: string }> => {
    if (bindingIntentId) return bindingBrowserRequest(api, bindingIntentId, 'grant');
    const expectedSn = serial.trim();
    const created = await api<{ id: string; launch_url: string }>('/binding-intents', { method: 'POST', body: JSON.stringify({ group_id: groupId, allowed_origin: location.origin, device_ws_url: deviceWsOverride?.trim(), ...(!localBluetooth ? { connector_origin: new URL(connectorUrl).origin } : {}), ...(expectedSn ? { expected_sn: expectedSn } : {}), locale }) });
    // Browser binding also needs a durable root before a device Token is issued.
    const launchToken = new URLSearchParams(new URL(created.launch_url).hash.slice(1)).get('launch');
    const intent = await api<BindingIntent>('/binding-intents/exchange', { method: 'POST', body: JSON.stringify({ launch_token: launchToken }) });
    const url = new URL(globalThis.location.href); url.searchParams.delete('binding_address_review'); url.searchParams.set('binding_intent', created.id); url.searchParams.set('binding_path', 'web'); url.searchParams.set('binding_path_locked', '1'); url.hash = '';
    globalThis.history.replaceState(globalThis.history.state, '', url); setBindingIntentId(created.id); setBindingIntent(intent);
    return api(`/binding-intents/${encodeURIComponent(created.id)}/grant`, { method: 'POST', body: '{}' });
  };
  const reportError = (integrationError: unknown): void => { if (deviceStepRef.current >= 1) return; setStarted(false); setDeviceStep(0); const message = integrationError instanceof Error ? integrationError.message : 'Device selection failed unexpectedly.'; void run(() => Promise.reject(new Error(message))); };
  const connectorUnavailable = (): void => {
    setStarted(false);
    void run(() => Promise.reject(new Error('The device connector is not ready yet. Wait a moment and try again.')));
  };
  const beginBinding = (): void => {
    if (!groupId || appPath) return;
    commitPath('web');
    setStarted(true); setDeviceStep(0);
    if (localBluetooth) { const start = startConnector.current; if (!start) { connectorUnavailable(); return; } void run(async () => { await start(createGrant); return true; }); return; }
    const start = startRemoteConnector.current; if (!start) { connectorUnavailable(); return; }
    void run(async () => { await start(createGrant); return true; }).then((opened) => { if (!opened) setStarted(false); });
  };
  const createNativeIntent = async (): Promise<void> => {
    if (!appPath || bindingIntentId || creatingNative) return;
    setCreatingNative(true);
    try {
      const result = await api<{ launch_url: string }>('/binding-intents', { method: 'POST', body: JSON.stringify({ group_id: groupId, allowed_origin: location.origin, device_ws_url: deviceWsOverride?.trim(), ...(serial.trim() ? { expected_sn: serial.trim() } : {}), network_mode: networkMode, locale }) });
      // Lock the app path only after the intent exists; a failed request must
      // leave the user free to switch back to browser binding.
      commitPath('app');
      const url = new URL(result.launch_url); url.searchParams.set('binding_path', 'app'); globalThis.history.replaceState(globalThis.history.state, '', url); setBindingIntentId(url.searchParams.get('binding_intent') ?? '');
    } finally { setCreatingNative(false); }
  };
  const intentWaiting = bindingIntent?.status === 'configured';
  // The dialog stays open after the device is online; the operator leaves it with Continue.
  const bindingCompleteDeviceId = bindingIntent?.status === 'completed' ? bindingIntent.device_id ?? '' : '';
  const serverFailure = bindingIntent?.failure_code;
  const nativeServerFailure = ['configured:DEVICE_OPERATION_TIMEOUT', 'configured:NETWORK'].includes(serverFailure ?? '');
  const serverConnectionFailed = serverFailure === 'SERVER_ONLINE_TIMEOUT' || nativeServerFailure;
  const rebindIssue = bindingIntent?.status === 'expired' ? 'BINDING_EXPIRED'
    : serverConnectionFailed ? 'SERVER_ONLINE_TIMEOUT'
    : bindingIntent ? (bindingIntent.status === 'completed' ? null : addressIssue) : null;
  const checkAgain = () => setSettingsAttempt((current) => current + 1);
  const startNewBinding = () => {
    const url = newBindingPathUrl(globalThis.location.href, appPath ? 'app' : 'web');
    url.searchParams.set('binding_address_review', '1');
    globalThis.location.assign(url.href);
  };
  const currentStep = appPath
    ? intentWaiting || serverConnectionFailed ? 3 : bindingIntentId ? nativeExecutor ? 2 : 1 : 0
    : webBindingStep(started, deviceStep, intentWaiting);
  return <div className="flow-layout binding-flow">
    <BindingHistory target={headerActions} t={t} currentId={bindingIntentId} disabled={started || creatingNative}/>
    <div className="binding-method-selector">
      <div className="binding-method-switch" role="group" aria-label={t('Connection method')}>
        <button type="button" aria-pressed={!appPath} disabled={creatingNative} onClick={() => choosePath('web')}>{t('Bind in browser')}</button>
        <button type="button" aria-pressed={appPath} disabled={creatingNative} onClick={() => choosePath('app')}>{t('Bind in native app')}</button>
      </div>
      {bindingIntentId ? <p>{t('Switching methods starts a new binding. The current task stays in Task history.')}</p> : null}
    </div>
    <Stepper steps={appPath ? ['Prepare connection', 'Approve the phone', 'Configure in app', 'Wait for device online', 'Binding complete'] : ['Connect Bluetooth', 'Provision Wi-Fi', 'Wait for device online']} current={appPath ? currentStep : Math.min(currentStep, 3)} t={t}/>
    {rebindIssue ? <BindingServerIssue t={t} issue={rebindIssue} onRebind={startNewBinding} activeNativeTask={nativeExecutor}/> : bindingCompleteDeviceId ? <section className="flow-stage"><div className="loading-panel" role="status"><span className="status-check" aria-hidden="true">✓</span><span>{t('The device is online. Click Continue for further operations.')}</span></div><div className="form-actions device-release-actions binding-complete-action"><Button kind="secondary" onClick={() => onNavigateDevice(bindingCompleteDeviceId)}>{t('Continue')}</Button></div></section> : intentWaiting ? <section className="flow-stage"><div className="loading-panel" role="status"><span className="spinner"/><span>{t('The device configuration is complete. Waiting for the server to confirm it online. If it stays here, long-press the device button for 8 seconds to restart the device.')}</span></div></section> : !started && !(appPath && bindingIntentId) ? <BindingPreparation
      onNavigateDevice={onNavigateDevice} t={t} appPath={appPath} localBluetooth={localBluetooth} locked={Boolean(bindingIntentId)}
      groupId={groupId} setGroupId={setGroupId} serial={serial} setSerial={setSerial}
      deviceWsUrl={deviceWsUrl} setDeviceWsUrl={setDeviceWsOverride} candidates={deviceWsCandidates}
      preparedIntent={Boolean(bindingIntentId)} reviewAddress={reviewAddress} canExportBackup={canExportBackup}
      networkMode={networkMode} setNetworkMode={setNetworkMode}
      ready={Boolean(currentCheck?.settings) && (!bindingIntentId || Boolean(bindingIntent)) && (appPath || connectorReady)} busy={creatingNative}
      settingsError={settingsError} addressIssue={addressIssue ?? null} onRetrySettings={checkAgain}
      onRebind={bindingIntent ? startNewBinding : undefined}
      onStart={appPath ? () => { void run(createNativeIntent); } : beginBinding}
    /> : null}
    {appPath && bindingIntent && currentCheck?.settings && !addressIssue && (!rebindIssue || rebindIssue === 'BINDING_EXPIRED' || nativeServerFailure) ? <NativeHandoffPanel intentId={bindingIntent.id} bindingStatus={bindingIntent.status} t={t} onExecutorChange={setNativeExecutor} onRebind={rebindIssue ? undefined : startNewBinding} recoveryOnly={nativeServerFailure}/> : null}
    {appPath && bindingIntentId && !rebindIssue && settingsError ? <section className="flow-stage"><BindingServerIssue t={t} onRetry={checkAgain}/></section> : null}
    {!appPath && !rebindIssue ? localBluetooth ? <EmbeddedDeviceProvisioner
      bleServiceUuid={bleServiceUuid} deviceWsUrl={deviceWsUrl.trim()} locale={locale} hidden={!started || intentWaiting || Boolean(bindingCompleteDeviceId)}
      registerStart={(start) => { startConnector.current = start; setConnectorReady(Boolean(start)); }}
      onStepChange={setDeviceStep} onProvisioned={() => {
        setDeviceStep(3);
        if (bindingIntentId) void api<BindingIntent>(`/binding-intents/${encodeURIComponent(bindingIntentId)}/browser`).then((intent) => setBindingIntent(intent));
      }} onAlreadyClaimed={onNavigateDevice} onError={reportError}
    /> : <RemoteDeviceProvisioner
      bleServiceUuid={bleServiceUuid} deviceWsUrl={deviceWsUrl.trim()} locale={locale} connectorUrl={connectorUrl}
      hidden={!started || intentWaiting || Boolean(bindingCompleteDeviceId)} registerStart={(start) => { startRemoteConnector.current = start; setConnectorReady(Boolean(start)); }}
      onProvisioned={() => setDeviceStep(3)} onAlreadyClaimed={onNavigateDevice}
    /> : null}
  </div>;
}

type StorageState = {
  scope?: 'group' | 'platform';
  driver: 'filesystem_http' | 'server_relay' | 's3_direct';
  driver_source: 'deployment_environment';
  driver_change_requires_restart: boolean;
  supported_drivers: readonly StorageState['driver'][];
  deployment_profile: string;
  max_file_bytes: number;
  max_storage_bytes: number;
  warning_ratio: number;
  stop_ratio: number;
  settings_updated_at: string | null;
  active_transfers: number;
  stored_bytes: number;
  capacity: { total: number; available: number; usedRatio: number } | null;
};

function formatStorageBytes(value: number): string {
  if (!Number.isFinite(value) || value < 0) return '—';
  const units = ['B', 'KB', 'MB', 'GB', 'TB']; let size = value; let unit = 0;
  while (size >= 1024 && unit < units.length - 1) { size /= 1024; unit += 1; }
  return `${size >= 10 || unit === 0 ? size.toFixed(unit === 0 ? 0 : 1) : size.toFixed(2)} ${units[unit]}`;
}

function formatStoragePercent(value: number, locale: Locale): string {
  const percent = Math.max(0, value * 100);
  if (percent > 0 && percent < 0.1) return '<0.1%';
  return percent.toLocaleString(locale, { maximumFractionDigits: 1 }) + '%';
}

function StorageWorkspace({ t, run }: { t: Translate; run: Runner }) {
  const locale = useContext(LocaleContext);
  const [state, setState] = useState<StorageState>();
  const [loadError, setLoadError] = useState('');
  const [loading, setLoading] = useState(true);
  const [maxStorageGb, setMaxStorageGb] = useState('');
  const [warningPercent, setWarningPercent] = useState('');
  const [stopPercent, setStopPercent] = useState('');
  const [reason, setReason] = useState('');
  const applyState = (next: StorageState): void => {
    setState(next);
    setMaxStorageGb(String(Number((next.max_storage_bytes / 1024 ** 3).toFixed(2))));
    setWarningPercent(String(Number((next.warning_ratio * 100).toFixed(1))));
    setStopPercent(String(Number((next.stop_ratio * 100).toFixed(1))));
  };
  const refresh = async (): Promise<void> => {
    setLoading(true);
    try { applyState(await api<StorageState>('/admin/storage')); setLoadError(''); }
    catch (cause) { setLoadError(errorMessage(cause)); }
    finally { setLoading(false); }
  };
  useEffect(() => { void refresh(); }, []);
  if (loading && !state) return <div className="loading-panel" role="status"><span className="spinner"/><span>{t('Loading storage configuration…')}</span></div>;
  if (!state) return <div className="error-panel" role="alert"><span className="error-mark">!</span><div><strong>{t('Storage configuration could not be loaded')}</strong><p>{t(errorCopy(loadError))}</p><Button readOnlySafe kind="secondary" icon="refresh" onClick={() => void refresh()}>{t('Try again')}</Button></div></div>;
  const logicalUsage = state.max_storage_bytes > 0 ? state.stored_bytes / state.max_storage_bytes : 0;
  const physicalUsage = state.capacity?.usedRatio ?? null;
  const displayUsage = Math.max(0, Math.min(1, logicalUsage));
  const storageAtRisk = logicalUsage >= 1 || physicalUsage !== null && physicalUsage >= state.stop_ratio
    ? 'stop'
    : physicalUsage !== null && physicalUsage >= state.warning_ratio ? 'warning' : 'healthy';
  const maxBytes = Math.round(Number(maxStorageGb) * 1024 ** 3);
  const warningRatio = Number(warningPercent) / 100;
  const stopRatio = Number(stopPercent) / 100;
  const valid = Number.isSafeInteger(maxBytes) && maxBytes >= state.max_file_bytes && warningRatio > 0 && stopRatio < 1 && warningRatio < stopRatio && reason.trim().length > 0;
  const drivers: Readonly<Record<StorageState['driver'], { title: string; description: string }>> = {
    filesystem_http: { title: 'Filesystem HTTP', description: 'The device uploads directly to this server and objects are stored on its filesystem.' },
    server_relay: { title: 'Server relay', description: 'The server relays bounded chunks into local immutable storage.' },
    s3_direct: { title: 'S3 direct', description: 'The device uploads to S3 with temporary signed requests; production requires this mode.' },
  };
  return <div className="storage-workspace">
    {loadError ? <div className="inline-alert inline-alert-error" role="alert">{t(errorCopy(loadError))}</div> : null}
    <section className="storage-overview-grid">
      <article className="content-card storage-capacity-card">
        <header><div><p className="eyebrow">{t(state.scope === 'group' ? 'Group storage usage' : 'Platform storage usage')}</p><h2>{formatStorageBytes(state.stored_bytes)} <small>{t('stored')}</small></h2></div><span className={`storage-health storage-health-${storageAtRisk}`}>{t(storageAtRisk === 'stop' ? 'Writes stopped' : storageAtRisk === 'warning' ? 'Near capacity' : 'Capacity healthy')}</span></header>
        <div className="storage-meter" role="progressbar" aria-label={t(state.scope === 'group' ? 'Group storage usage' : 'Platform storage usage')} aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.min(100, Number((displayUsage * 100).toFixed(1)))}><span style={{ width: `${displayUsage * 100}%` }}/></div>
        <div className="storage-meter-labels"><span>{t('{percent} of the configured limit used', { percent: formatStoragePercent(logicalUsage, locale) })}</span><span>{state.scope === 'group' ? t('Usage is scoped to your group; capacity limits are shared by the deployment.') : t('{remaining} remaining within the configured limit', { remaining: formatStorageBytes(Math.max(0, state.max_storage_bytes - state.stored_bytes)) })}</span></div>
        {physicalUsage !== null && state.capacity ? <div className="physical-capacity"><div><span>{t('Host disk usage')}</span><strong>{formatStoragePercent(physicalUsage, locale)}</strong></div><div className="physical-capacity-meter" role="progressbar" aria-label={t('Host disk usage')} aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(physicalUsage * 100)}><span style={{ width: `${Math.min(1, physicalUsage) * 100}%` }}/><i className="warning-mark" style={{ left: `${state.warning_ratio * 100}%` }}/><i className="stop-mark" style={{ left: `${state.stop_ratio * 100}%` }}/></div><small>{t('{available} physical space available; this includes files outside Voicecan.', { available: formatStorageBytes(state.capacity.available) })}</small></div> : <div className="physical-capacity physical-capacity-external"><span>{t(state.scope === 'group' ? 'Host disk usage is restricted to administrators.' : 'Physical capacity is managed by the object store')}</span></div>}
        <dl className="storage-stat-grid"><div><dt>{t('Configured upper limit')}</dt><dd>{formatStorageBytes(state.max_storage_bytes)}</dd></div><div><dt>{t('Single file limit')}</dt><dd>{formatStorageBytes(state.max_file_bytes)}</dd></div><div><dt>{t('Active transfers')}</dt><dd>{state.active_transfers.toLocaleString()}</dd></div></dl>
      </article>
      <aside className="content-card storage-driver-card"><span className="storage-driver-icon"><Icon name="storage" size={24}/></span><p className="eyebrow">{t('Storage type')}</p><h2>{t(drivers[state.driver].title)}</h2><p>{t(drivers[state.driver].description)}</p><dl><div><dt>{t('Configuration source')}</dt><dd>{t('Deployment environment')}</dd></div><div><dt>{t('Deployment profile')}</dt><dd>{t(state.deployment_profile)}</dd></div></dl><div className="impact-note"><strong>{t('Restart required to change storage type')}</strong><p>{t('Set VOICECAN_STORAGE_DRIVER and the matching storage credentials in the deployment environment, then restart the server. Runtime limits below do not require a restart.')}</p></div></aside>
    </section>
    <section className="content-card storage-types-card"><header><div><p className="eyebrow">{t('Available storage types')}</p><h2>{t('Choose the deployment model before changing the driver')}</h2></div><Button readOnlySafe kind="ghost" icon="refresh" disabled={loading} onClick={() => void refresh()}>{t('Refresh status')}</Button></header><div className="storage-type-grid">{state.supported_drivers.map((driver) => <article className={driver === state.driver ? 'active' : undefined} key={driver}><span><Icon name="storage" size={18}/></span><div><strong>{t(drivers[driver].title)}</strong><p>{t(drivers[driver].description)}</p></div>{driver === state.driver ? <b>{t('Current')}</b> : <small>{t('Deployment change')}</small>}</article>)}</div></section>
    <section className="operation-card storage-policy-card"><div className="settings-intro"><span className="settings-mark"><Icon name="storage" size={20}/></span><div><h2>{t('Runtime capacity policy')}</h2><p>{t('These settings are stored by the Device Server, audited, and applied to new uploads immediately on every instance.')}</p></div></div><form className="form-grid" onSubmit={(event) => event.preventDefault()}>
      <Field id="storage-max-gb" label={t('Storage upper limit (GB)')} hint={t('Must be at least the configured single-file limit of {limit}.', { limit: formatStorageBytes(state.max_file_bytes) })}><input id="storage-max-gb" type="number" min={state.max_file_bytes / 1024 ** 3} step="0.25" value={maxStorageGb} onChange={(event) => setMaxStorageGb(event.target.value)}/></Field>
      <Field id="storage-warning-percent" label={t('Capacity warning threshold (%)')} hint={t('Warn operators when physical disk usage reaches this level.')}><input id="storage-warning-percent" type="number" min="1" max="98" step="0.1" value={warningPercent} onChange={(event) => setWarningPercent(event.target.value)}/></Field>
      <Field id="storage-stop-percent" label={t('Stop writes threshold (%)')} hint={t('New uploads are rejected when physical disk usage reaches this level.')}><input id="storage-stop-percent" type="number" min="2" max="99" step="0.1" value={stopPercent} onChange={(event) => setStopPercent(event.target.value)}/></Field>
      <Field id="storage-change-reason" label={t('Change reason')} value={reason} onChange={setReason} wide required/>
      <div className="impact-note field-wide"><strong>{t('Immediate effect')}</strong><p>{t('Lowering the upper limit below current usage does not delete files; it blocks new uploads until usage falls below the limit.')}</p></div>
      <Actions><Button id="save-storage-settings" icon="check" disabled={!valid} onClick={() => void run(() => api<StorageState>('/admin/storage', { method: 'PATCH', body: JSON.stringify({ max_storage_bytes: maxBytes, warning_ratio: warningRatio, stop_ratio: stopRatio, reason: reason.trim() }) })).then((updated) => { if (updated) { applyState(updated); setReason(''); } })}>{t('Save storage policy')}</Button></Actions>
    </form></section>
  </div>;
}

function InspectorWorkspace({ t, run }: { t: Translate; run: Runner }) {
  const [endpointId, setEndpointId] = useState(''); const [status, setStatus] = useState('dead'); const [deliveryId, setDeliveryId] = useState(''); const [reason, setReason] = useState('');
  return <div className="operation-layout"><FlowHeader eyebrow={t('Operations')} title={t('Delivery inspector')} description={t('Inspect delivery metadata without exposing signing secrets.')} icon="pulse"/><div className="operation-card"><form className="form-grid" onSubmit={(event) => event.preventDefault()}><ResourcePicker id="inspector-endpoint" label={t('Endpoint')} endpoint="/event-endpoints" value={endpointId} onChange={setEndpointId} t={t} required/><Field id="inspector-status" label={t('Status')} value={status} onChange={setStatus} options={['dead', 'pending', 'delivered', 'canceled'].map((value) => ({ value, label: t(value) }))}/><Actions><Button readOnlySafe id="inspect-deliveries" onClick={() => void run(() => api(`/event-endpoints/${encodeURIComponent(endpointId)}/deliveries?status=${encodeURIComponent(status)}`))}>{t('Inspect deliveries')}</Button></Actions><div className="section-divider field-wide"><span>{t('Replay one delivery')}</span></div><Field id="replay-delivery" label={t('Delivery ID to replay')} value={deliveryId} onChange={setDeliveryId}/><Field id="replay-reason" label={t('Replay reason')} value={reason} onChange={setReason}/><Actions><Button id="replay-delivery-button" kind="secondary" onClick={() => void run(() => api(`/event-deliveries/${encodeURIComponent(deliveryId)}/replay`, { method: 'POST', body: JSON.stringify({ reason: reason.trim() }) }))}>{t('Replay delivery')}</Button></Actions></form></div></div>;
}
