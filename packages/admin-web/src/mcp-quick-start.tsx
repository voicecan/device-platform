import { useContext, useEffect, useRef, useState } from 'react';
import { api, errorMessage } from './api.js';
import { errorCopy, LocaleContext, type Locale } from './i18n.js';
import { readMcpConnectionStatus, type McpAccess, type McpConnectionStatus } from './mcp-connection-status.js';
import { recordingVerificationTask } from './recording-task.js';
import { agentAccessApplicationName, agentAccessWideningBody, aiClientNames, aiClientOrder, aiClientTransport, metadataScopes, otherAiClients, RecordingTrial, remoteMcpAddress, RemoteToolSetup, scopesForPreset, type AccessPreset, type AiClient } from './recording-use-paths.js';
import { Button, collectionOf, Field, Icon, type Translate } from './ui.js';

type LocalPlan = {
  configuration: string; install_command: string | null; verify_command?: string | null;
  server_name: string; installation?: string | null; verified_tools?: number | null; expires_at: string;
};
type Group = { id: string; name: string };
type Application = { id: string; name: string; group_id: string; status: string; channels: string[]; version: number };
type Setup =
  | { kind: 'local'; plan: LocalPlan }
  | { kind: 'remote'; url: string; scopes: string[]; name: string; applicationName: string };

const viewerRecordingScopes = [...metadataScopes, 'recordings:download_link:create'];

const clientPreference = 'voicecan.ai.client';
const loopbackHosts = new Set(['localhost', '127.0.0.1', '[::1]']);
const localSetupHints: Partial<Record<AiClient, string>> = {
  deepseek_harness: 'Save the configuration as voicecan-mcp.yml, then run dsh web --patch ./voicecan-mcp.yml on this computer.',
  claude: 'In Claude Desktop, open Settings → Developer → Edit Config, merge the configuration, then restart Claude Desktop.',
  workbuddy: 'In WorkBuddy, open Plugins → MCP Servers → Configure MCP. Merge the entry into the existing configuration.',
};

function localAdminAddress(mcpUrl: string | undefined): URL | undefined {
  if (!mcpUrl) return undefined;
  try {
    const endpoint = new URL(mcpUrl);
    if (loopbackHosts.has(endpoint.hostname) && ['http:', 'https:'].includes(endpoint.protocol) && !endpoint.username && !endpoint.password) {
      return new URL('/admin' + window.location.search, endpoint.origin);
    }
  } catch { /* The server has no usable local address. */ }
  return undefined;
}

/** Server entry name used when the status payload has not loaded one yet. */
function setupNameFor(client: AiClient): string {
  return aiClientNames[client].toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '');
}

function preferredClient(): AiClient {
  try {
    const value = sessionStorage.getItem(clientPreference);
    if (value && Object.hasOwn(aiClientNames, value)) return value as AiClient;
  } catch { /* Preferences are optional. */ }
  return 'codex';
}

async function prepareRemoteApplication(groupId: string, scopes: string[], access: AccessPreset, confirmWidening: (question: string) => boolean, question: string): Promise<Application> {
  const applications = await api<Application[]>('/open-platform/applications');
  const existing = applications.find((app) => app.group_id === groupId && app.name === agentAccessApplicationName && app.status !== 'archived');
  if (existing) {
    const detail = await api<Application & { permissions: string[] }>('/open-platform/applications/' + encodeURIComponent(existing.id));
    if (detail.status !== 'active' || !detail.channels.includes('mcp_remote')) throw new Error('Review the existing connection in Advanced.');
    const missing = scopes.filter((scope) => !detail.permissions.includes(scope));
    if (!missing.length) return detail;
    // Widening an existing grant is a sensitive action: ask first, then extend it
    // instead of sending the operator to another page.
    if (!confirmWidening(question)) throw new Error('ACCESS_PRESET_UNCHANGED');
    await api(`/open-platform/applications/${encodeURIComponent(detail.id)}/permissions`, {
      method: 'PUT',
      body: JSON.stringify(agentAccessWideningBody(detail.version, scopes, missing)),
    });
    return await api<Application & { permissions: string[] }>('/open-platform/applications/' + encodeURIComponent(detail.id));
  }
  return api<Application>('/open-platform/applications', {
    method: 'POST',
    body: JSON.stringify({
      group_id: groupId, name: agentAccessApplicationName, channels: ['mcp_remote'], permissions: scopes,
      reason: 'Prepare a group-scoped remote AI connection',
    }),
  });
}


export function McpQuickStart({ t, canConfigure, recordingId }: {
  t: Translate; canConfigure: boolean; recordingId?: string | undefined;
}) {
  const locale = useContext(LocaleContext);
  const [status, setStatus] = useState<McpConnectionStatus>();
  const [groups, setGroups] = useState<Group[]>([]);
  const [groupId, setGroupId] = useState('');
  const [applicationId, setApplicationId] = useState('');
  const [client, setClient] = useState<AiClient>(preferredClient);
  const [access, setAccess] = useState<AccessPreset>('metadata');
  const [consent, setConsent] = useState(false);
  const [step, setStep] = useState(1);
  const [trialVisited, setTrialVisited] = useState(false);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const [error, setError] = useState('');
  const [copyNotice, setCopyNotice] = useState<{ step: 'address' | 'setup' | 'verify'; message: string }>();
  const [setup, setSetup] = useState<Setup>();
  const selectedGroup = groups.find((group) => group.id === groupId);
  const primary = client !== 'generic';
  const reach = status?.deployment?.reach ?? 'local';
  const address = remoteMcpAddress(status?.mcp_url ?? '');
  const localAdmin = localAdminAddress(status?.mcp_url);
  const isLocal = Boolean(status?.available && localAdmin?.origin === window.location.origin);
  // A client that cannot run the stdio handshake itself always needs an address;
  // one that can prefers stdio while this page is opened on the server machine.
  const transport = aiClientTransport(client);
  const useUrlPath = transport === 'http' || (transport === 'both' && !isLocal);
  const setupAddress = useUrlPath ? address ?? status?.mcp_url ?? '' : '';
  // The client reaches this address itself, so a loopback address only works when
  // the client runs on this machine as well.
  const addressNeedsPublicHost = useUrlPath && !address && reach !== 'public';
  const serverReady = Boolean(address) || isLocal;
  const requiresLocalConnection = transport === 'stdio' && Boolean(address);
  const configuredName = status?.server_names?.[access === 'control' ? 'recordings' : access];
  const viewerScopes = access === 'metadata' ? metadataScopes : viewerRecordingScopes;
  const remoteApplications = status?.remote_applications ?? [];
  const canUseExistingApp = !canConfigure && Boolean(address) && remoteApplications.length > 0;
  const compatibleApps = remoteApplications.filter((app) => app.group_id === groupId && viewerScopes.every((scope) => app.scopes.includes(scope)));
  const selectedApp = compatibleApps.find((app) => app.id === applicationId) ?? compatibleApps[0];
  const canReadAudio = canConfigure || remoteApplications.some((app) =>
    app.group_id === groupId && viewerRecordingScopes.every((scope) => app.scopes.includes(scope)));
  const canPrepare = (canConfigure || (canUseExistingApp && Boolean(selectedApp))) &&
    !busy && !loading && serverReady && !requiresLocalConnection && Boolean(groupId && consent && configuredName);
  const serverName = (setup?.kind === 'local' ? setup.plan.server_name : setup?.name) ?? configuredName;

  useEffect(() => {
    const controller = new AbortController();
    setLoading(true);
    setError('');
    void readMcpConnectionStatus(controller.signal).then(async (availability) => {
      const apps = (availability.remote_applications ?? []).filter((app) => metadataScopes.every((scope) => app.scopes.includes(scope)));
      const data = canConfigure || apps.length ? await api('/user-groups', { signal: controller.signal }) : [];
      if (controller.signal.aborted) return;
      const list = collectionOf(data)
        .filter((group) => canConfigure || apps.some((app) => app.group_id === group.id))
        .map((group) => ({ id: String(group.id), name: String(group.name) }));
      setGroups(list);
      // Default to the caller's own group: a System Admin sees every group but
      // almost always wants the fleet they belong to.
      const own = list.find((group) => group.id === availability.own_group_id) ?? (list.length === 1 ? list[0] : undefined);
      setGroupId((previous) => list.some((group) => group.id === previous) ? previous : own?.id ?? '');
      if (!canConfigure && !apps.some((app) => viewerRecordingScopes.every((scope) => app.scopes.includes(scope)))) {
        setAccess('metadata');
      }
      setStatus({ ...availability, remote_applications: apps });
    }).catch((cause) => {
      if (!controller.signal.aborted) setError(errorMessage(cause));
    }).finally(() => {
      if (!controller.signal.aborted) setLoading(false);
    });
    return () => controller.abort();
  }, [attempt, canConfigure]);

  function reset() {
    setSetup(undefined);
    setCopyNotice(undefined);
    setError('');
    setConsent(false);
  }

  function chooseClient(value: AiClient) {
    setClient(value);
    try { sessionStorage.setItem(clientPreference, value); } catch { /* Preferences are optional. */ }
    reset();
  }

  function goToStep(next: number) {
    setStep(next);
    if (next === 3) setTrialVisited(true);
  }

  function continueTo(next: number) {
    goToStep(next);
    document.getElementById(`ai-mcp-step-${next}`)?.focus();
  }

  async function prepare() {
    if (!canPrepare) return;
    setBusy(true);
    setError('');
    setCopyNotice(undefined);
    try {
      if (useUrlPath && setupAddress) {
        const scopes = canConfigure ? [...scopesForPreset(access)] : viewerScopes;
        const application = canConfigure
          ? await prepareRemoteApplication(groupId, scopes, access, (question) => globalThis.confirm(question),
              t('This connection already exists with fewer permissions. Extend it to the selected access level?'))
          : selectedApp;
        if (application) setSetup({ kind: 'remote', url: setupAddress, scopes, applicationName: application.name, name: configuredName ?? setupNameFor(client) });
      } else if (isLocal) {
        const plan = await api<LocalPlan>('/open-platform/mcp-quick-connect', {
          method: 'POST',
          body: JSON.stringify({ group_id: groupId, client, access, consent }),
        });
        setSetup({ kind: 'local', plan });
      }
    } catch (cause) {
      setError(errorMessage(cause));
    } finally {
      setBusy(false);
    }
  }

  async function copy(value: string, step: 'address' | 'setup' | 'verify' = 'setup') {
    try {
      await navigator.clipboard.writeText(value);
      setCopyNotice({ step, message: step === 'address' ? 'MCP address copied.' : 'Copied. Complete the next step in your AI tool.' });
    } catch {
      setCopyNotice({ step, message: 'Copy failed. Select and copy the text manually.' });
    }
  }

  const verification = access !== 'metadata' && serverName ? recordingVerificationTask({ locale, serverName }) : '';
  const setupSteps = ['Deploy', 'Connect', 'Verify'] as const;
  const trialBlocked = loading ? 'Loading connection options…' : requiresLocalConnection
    ? 'Complete step 2 to connect your AI tool.' : !serverName
      ? 'Could not load the MCP connection name. Refresh the page to try again.' : canConfigure && !groupId
        ? 'Choose a device group in step 2.' : undefined;
  const connectLabel = 'Prepare connection';
  return <div className="ai-mcp-guide">
    <nav aria-label={t('MCP setup steps')}>
      <ol className="ai-mcp-steps">
        {setupSteps.map((label, index) => {
          const number = index + 1;
          return <li key={label}>
            <button id={`ai-mcp-step-${number}`} className="ai-mcp-step-button" type="button"
              aria-current={step === number ? 'step' : undefined} aria-controls={`ai-mcp-panel-${number}`} onClick={() => goToStep(number)}>
              <span className="ai-mcp-step-number" aria-hidden="true">{number}</span>
              <span>{t(label)}</span>
            </button>
          </li>;
        })}
      </ol>
    </nav>
    <section id="ai-mcp-panel-1" className="ai-mcp-panel" aria-labelledby="ai-mcp-step-1" hidden={step !== 1}>
      {loading ? <p role="status">{t('Loading connection options…')}</p> : status ? <>
        <div className="ai-status-line" role="status">
          <Icon name="server" size={17}/>
          <div>
            {status.deployment ? <p className="ai-deployment-badge">
              {status.deployment.reach === 'public' ? t('Public deployment') : status.deployment.reach === 'intranet' ? t('Intranet deployment') : t('Local deployment')}
              {' · '}<code>{status.deployment.base_url}</code>
              {status.deployment.reach === 'public' ? null : ` · ${t('vendor-hosted agents cannot reach this address')}`}
            </p> : null}
            {address ? <>
              <strong>{t('MCP address')}</strong>
              <div className="ai-mcp-address">
                <code>{address}</code>
                <Button type="button" readOnlySafe kind="secondary" icon="copy" onClick={() => void copy(address, 'address')}>{t('Copy address')}</Button>
              </div>
              <p>{t('Use this address in your AI tool and sign in to authorize access.')}</p>
              {copyNotice?.step === 'address' ? <p>{t(copyNotice.message)}</p> : null}
            </> : isLocal ? <>
              <strong>{t('Connect on this computer')}</strong>
              <p>{t(!canConfigure ? 'Ask an administrator to set up a connection for your device group.'
                : 'Generate the connection configuration on this computer and follow the steps for your tool.')}</p>
            </> : <>
              <strong>{t('Set up an MCP address')}</strong>
              <p>{t('Configure a reachable HTTPS address to continue.')}</p>
              {status.available && localAdmin ? <a href={localAdmin.href}>{t('Open local AI Connections')}</a> : null}
            </>}
          </div>
        </div>
        <details className="recording-disclosure ai-server-instructions">
          <summary>{t('Set up the HTTPS server address')}</summary>
          <ol>
            <li>{t('On the server, set VOICECAN_PUBLIC_BASE_URL to the HTTPS address your AI tool can reach, such as https://device.example.com.')}</li>
            <li>{t('Forward /mcp, /oauth/, /.well-known/, /admin, /api/ and /recording-download/ through the HTTPS reverse proxy to Device Platform.')}</li>
            <li>{t('Restart the service with your deployment settings, then refresh this page to see the MCP address.')}</li>
          </ol>
          {address ? <a href={new URL('/.well-known/oauth-authorization-server', address).href} target="_blank" rel="noreferrer">{t('Open OAuth discovery')}</a> : null}
        </details>
      </> : null}
      {error && !status ? <div role="alert" className="inline-alert inline-alert-error">
        <p>{t(errorCopy(error))}</p>
        <Button type="button" readOnlySafe kind="secondary" onClick={() => setAttempt((value) => value + 1)}>{t('Try again')}</Button>
      </div> : null}
      {serverReady ? <div className="ai-setup-actions ai-mcp-footer">
        <Button type="button" readOnlySafe onClick={() => continueTo(2)}>{t('Continue to connect')}</Button>
      </div> : null}
    </section>
    <section id="ai-mcp-panel-2" className="ai-mcp-panel" aria-labelledby="ai-mcp-step-2" hidden={step !== 2} aria-busy={loading || busy}>
      <fieldset className="ai-setup-section" disabled={busy}>
        <legend>{t('Choose your agent')}</legend>
        <div className="ai-tool-options">
          {aiClientOrder.map((id) => <label key={id} className="ai-tool-choice">
            <input type="radio" name="voicecan-ai-client" checked={client === id} onChange={() => chooseClient(id)}/>
            <span>{aiClientNames[id]}</span>
          </label>)}
          <label className="ai-tool-choice">
            <input type="radio" name="voicecan-ai-client" checked={client === 'generic'} onChange={() => chooseClient(otherAiClients[0])}/>
            <span>{t('Other tools')}</span>
          </label>
        </div>
        {!primary && otherAiClients.length > 1 ? <Field id="ai-other-tool" label={t('Other tools')} value={client} onChange={(value) => chooseClient(value as AiClient)}
          options={otherAiClients.map((id) => ({ value: id, label: t(aiClientNames[id]) }))}/> : null}
      </fieldset>

      <fieldset className="ai-setup-section" disabled={busy}>
        <legend>{t('What this agent may read')}</legend>
        <div className="ai-tool-options ai-access-presets">
          <label className="ai-tool-choice">
            <input type="radio" name="voicecan-access" checked={access === 'metadata'} onChange={() => { setAccess('metadata'); reset(); }}/>
            <span>{t('Lists and metadata')}</span>
            <small>{t('Devices, recordings and events. No audio.')}</small>
          </label>
          <label className="ai-tool-choice">
            <input type="radio" name="voicecan-access" checked={access === 'recordings'} disabled={!canReadAudio} onChange={() => { setAccess('recordings'); reset(); }}/>
            <span>{t('Recordings and audio')}</span>
            <small>{t('Adds temporary download links for the audio.')}</small>
          </label>
          <label className="ai-tool-choice">
            <input type="radio" name="voicecan-access" checked={access === 'control'} disabled={!canReadAudio} onChange={() => { setAccess('control'); reset(); }}/>
            <span>{t('Full device control')}</span>
            <small>{t('Adds sync requests and command state.')}</small>
          </label>
        </div>
      </fieldset>

      {loading ? <p role="status">{t('Loading connection options…')}</p> : !canConfigure && !canUseExistingApp
        ? <p className="hint">{t('Ask an administrator to set up a connection for your device group.')}</p> : status ? <>
        <fieldset className="ai-setup-section ai-connection-form" disabled={busy}>
          <legend className="sr-only">{t('Set up access')}</legend>
          {addressNeedsPublicHost ? <p className="hint">{t('{client} reaches this address itself. Publish it on your network or set VOICECAN_PUBLIC_BASE_URL for an HTTPS address.', { client: t(aiClientNames[client]) })}</p> : null}
          {requiresLocalConnection ? <p className="hint">{t('DeepSeek Harness currently uses the local connection. Its MCP client does not support this server’s OAuth sign-in.')}</p> : serverReady ? <>
            {groups.length > 1 ? <Field id="ai-group" label={t('Device group')} value={groupId} onChange={(value) => { setGroupId(value); reset(); }}
              placeholder={t('Choose a group')} options={groups.map((group) => ({ value: group.id, label: group.name }))}/> : null}
            {!groups.length ? <p className="hint">{t('Create a device group before connecting a tool.')}</p> : null}
            {compatibleApps.length > 1 && canUseExistingApp ? <Field id="ai-application" label={t('Application')} value={selectedApp?.id ?? ''}
              onChange={(value) => { setApplicationId(value); reset(); }}
              options={compatibleApps.map((app) => ({ value: app.id, label: app.name }))}/> : null}
            {selectedGroup ? <label className="ai-consent">
              <input type="checkbox" checked={consent} onChange={(event) => setConsent(event.target.checked)}/>
              <span>{t(access === 'control'
                ? 'Allow this tool to read and download recordings and to control devices in {group}.'
                : access === 'recordings'
                  ? 'Allow this tool to read and download current and future recordings in {group}.'
                  : 'Allow this tool to view the device and recording lists in {group}.', { group: selectedGroup.name })}</span>
            </label> : null}
            <div className="ai-setup-actions">
              <Button type="button" readOnlySafe={canUseExistingApp} disabled={!canPrepare} onClick={() => void prepare()}>{t(busy ? 'Preparing connection…' : connectLabel)}</Button>
            </div>
          </> : <p className="hint">{t('Complete step 1 to generate the connection configuration.')}</p>}
        </fieldset>

        {setup ? <section className="ai-setup-section ai-setup-result" aria-label={t('Connection configuration')}>
          <div className="ai-status-line">
            <Icon name="code" size={17}/>
            <div>
              <strong>{t('Configuration ready — client connection not yet verified')}</strong>
            </div>
          </div>
          {setup.kind === 'remote' ? <RemoteToolSetup t={t} client={client} url={setup.url} scopes={setup.scopes} name={setup.name}
            applicationName={setup.applicationName} copy={(value) => void copy(value)}/> : <>
            <p>{t(localSetupHints[client] ?? (setup.plan.install_command
              ? 'Run the setup command in the terminal on this computer.' : 'Merge the server entry into the settings for your AI tool.'))}</p>
            {client === 'openclaw' ? <p>{t('Stop the OpenClaw Gateway during setup, then start it again after signing in.')}</p> : null}
            <div className="ai-setup-actions">
              <Button type="button" readOnlySafe kind="secondary" icon="copy" onClick={() => void copy(setup.plan.install_command ?? setup.plan.configuration)}>
                {t(setup.plan.install_command ? 'Copy setup command' : 'Copy configuration')}
              </Button>
              {setup.plan.verify_command ? <Button type="button" readOnlySafe kind="ghost" onClick={() => void copy(setup.plan.verify_command!)}>{t('Copy verification command')}</Button> : null}
            </div>
            <details className="recording-disclosure">
              <summary>{t('View manual configuration')}</summary>
              {setup.plan.install_command ? <pre><code>{setup.plan.install_command}</code></pre> : null}
              <pre><code>{setup.plan.configuration}</code></pre>
            </details>
          </>}
        </section> : null}
      </> : null}
      {error && status ? <div role="alert" className="inline-alert inline-alert-error"><p>{t(errorCopy(error))}</p></div> : null}
      {copyNotice?.step === 'setup' ? <p role="status" className="hint">{t(copyNotice.message)}</p> : null}
      {setup ? <div className="ai-setup-actions ai-mcp-footer">
        <Button type="button" readOnlySafe kind="secondary" onClick={() => continueTo(3)}>{t('Continue to verification')}</Button>
      </div> : null}
    </section>
    <section id="ai-mcp-panel-3" className="ai-mcp-panel" aria-labelledby="ai-mcp-step-3" hidden={step !== 3}>
      {trialBlocked ? <p role="status">{t(trialBlocked)}</p> : access === 'metadata' ? <>
        <p>{t('Paste the test into your AI tool to check the MCP connection.')}</p>
        <p className="hint">{t('To generate meeting notes, grant recording access in Advanced settings.')}</p>
        <details className="recording-disclosure"><summary>{t('View verification task')}</summary><p className="recording-task-text">{verification}</p></details>
        <div className="ai-setup-actions ai-mcp-footer">
          <Button type="button" readOnlySafe icon="copy" disabled={!verification} onClick={() => void copy(verification, 'verify')}>{t('Copy connection test')}</Button>
          {copyNotice?.step === 'verify' ? <span role="status" className="hint">{t(copyNotice.message)}</span> : null}
        </div>
      </> : trialVisited && serverName ? <RecordingTrial key={`${groupId}:${serverName}:${recordingId ?? ''}`} t={t} recordingId={recordingId} serverName={serverName} groupId={groupId} client={client}/> : null}
    </section>
  </div>;
}
