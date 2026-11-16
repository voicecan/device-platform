import { useContext, useEffect, useRef, useState } from 'react';
import { api, errorMessage } from './api.js';
import { errorCopy, LocaleContext, type Locale } from './i18n.js';
import { readMcpConnectionStatus, type McpAccess, type McpConnectionStatus } from './mcp-connection-status.js';
import { recordingVerificationTask } from './recording-task.js';
import { aiClientNames, metadataScopes, otherAiClients, primaryAiClients, recordingScopes, RecordingTrial, remoteMcpAddress, RemoteToolSetup, type AiClient } from './recording-use-paths.js';
import { Button, collectionOf, Field, Icon, type Translate } from './ui.js';

type LocalPlan = {
  configuration: string; install_command: string | null; verify_command?: string | null;
  server_name: string; installation?: string | null; verified_tools?: number | null; expires_at: string;
};
type Group = { id: string; name: string };
type Application = { id: string; name: string; group_id: string; status: string; channels: string[] };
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

function preferredClient(): AiClient {
  try {
    const value = sessionStorage.getItem(clientPreference);
    if (value && Object.hasOwn(aiClientNames, value)) return value as AiClient;
  } catch { /* Preferences are optional. */ }
  return 'codex';
}

async function prepareRemoteApplication(groupId: string, scopes: string[], access: McpAccess): Promise<Application> {
  const name = access === 'recordings' ? 'Voicecan AI · Recording access' : 'Voicecan AI · List access';
  const applications = await api<Application[]>('/open-platform/applications');
  const existing = applications.find((app) => app.group_id === groupId && app.name === name && app.status !== 'archived');
  if (existing) {
    const detail = await api<Application & { permissions: string[] }>('/open-platform/applications/' + encodeURIComponent(existing.id));
    if (detail.status !== 'active' || !detail.channels.includes('mcp_remote') || detail.permissions.length !== scopes.length || !scopes.every((scope) => detail.permissions.includes(scope))) {
      throw new Error('Review the existing application in Custom links.');
    }
    return detail;
  }
  return api<Application>('/open-platform/applications', {
    method: 'POST',
    body: JSON.stringify({
      group_id: groupId, name, channels: ['mcp_remote'], permissions: scopes,
      reason: 'Prepare a group-scoped remote AI connection',
    }),
  });
}

function CodexQuickstartGuide({ locale, t }: { locale: Locale; t: Translate }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [open, setOpen] = useState(false);
  const image = `/admin/codex-quickstart/${locale}.webp`;
  return <>
    <Button type="button" readOnlySafe kind="secondary" aria-haspopup="dialog" onClick={() => {
      dialog.current?.showModal();
      setOpen(true);
    }}>{t('User guide')}</Button>
    <dialog ref={dialog} className="recording-dialog codex-quickstart-dialog" aria-labelledby="codex-quickstart-title" onClose={() => setOpen(false)}>
      <header className="recording-dialog-header">
        <h2 id="codex-quickstart-title">{t('Codex user guide')}</h2>
        <div className="codex-quickstart-actions">
          <a className="button button-ghost" href={image} target="_blank" rel="noreferrer">{t('View full-size image')}</a>
          <button type="button" className="recording-icon-button" aria-label={t('Close')} onClick={() => dialog.current?.close()}>
            <Icon name="close"/>
          </button>
        </div>
      </header>
      {open ? <img className="codex-quickstart-image" src={image} width={2160} height={2100} decoding="async"
        alt={t('Add Voicecan to Codex, choose a synced recording, and paste its analysis task into a new Codex chat.')}/> : null}
    </dialog>
  </>;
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
  const [access, setAccess] = useState<McpAccess>('recordings');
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
  const primary = primaryAiClients.some((choice) => choice === client);
  const address = remoteMcpAddress(status?.mcp_url ?? '');
  const localAdmin = localAdminAddress(status?.mcp_url);
  const isLocal = Boolean(status?.available && localAdmin?.origin === window.location.origin);
  const serverReady = Boolean(address) || isLocal;
  const requiresLocalConnection = Boolean(address && client === 'deepseek_harness');
  const configuredName = status?.server_names?.[access];
  const viewerScopes = access === 'recordings' ? viewerRecordingScopes : metadataScopes;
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
      setGroupId((previous) => list.some((group) => group.id === previous) ? previous : list.length === 1 ? list[0]!.id : '');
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

  async function prepare(install: boolean) {
    if (!canPrepare) return;
    setBusy(true);
    setError('');
    setCopyNotice(undefined);
    try {
      if (isLocal) {
        const plan = await api<LocalPlan>('/open-platform/mcp-quick-connect', {
          method: 'POST',
          body: JSON.stringify({ group_id: groupId, client, access, consent, install }),
        });
        setSetup({ kind: 'local', plan });
      } else if (address && configuredName) {
        const scopes = canConfigure && access === 'recordings' ? recordingScopes : viewerScopes;
        const application = canConfigure ? await prepareRemoteApplication(groupId, scopes, access) : selectedApp;
        if (application) setSetup({ kind: 'remote', url: address, scopes, applicationName: application.name, name: configuredName });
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

  const verification = access === 'metadata' && serverName ? recordingVerificationTask({ locale, serverName }) : '';
  const setupSteps = ['MCP connection', 'Connect an AI tool', access === 'recordings' ? 'Analyze recording' : 'Verify the MCP call'] as const;
  const trialBlocked = loading ? 'Loading connection options…' : requiresLocalConnection
    ? 'Complete step 2 to connect your AI tool.' : !serverName
      ? 'Could not load the MCP connection name. Refresh the page to try again.' : canConfigure && !groupId
        ? 'Choose a device group in step 2.' : undefined;
  const connectLabel = isLocal && client === 'codex' && status?.can_install ? 'Add to Codex' : 'Generate connection configuration';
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
              <p>{t(!canConfigure ? 'Ask an administrator to set up a connection for your device group.' : connectLabel === 'Add to Codex'
                ? 'Grant access, then click “Add to Codex” on this computer.'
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
        <legend>{t('Choose your AI tool')}</legend>
        <div className="ai-tool-options">
          {primaryAiClients.map((id) => <label key={id} className="ai-tool-choice">
            <input type="radio" name="voicecan-ai-client" checked={client === id} onChange={() => chooseClient(id)}/>
            <span>{aiClientNames[id]}</span>
          </label>)}
          <label className="ai-tool-choice">
            <input type="radio" name="voicecan-ai-client" checked={!primary} onChange={() => chooseClient(otherAiClients[0])}/>
            <span>{t('Other tools')}</span>
          </label>
        </div>
        {!primary ? <Field id="ai-other-tool" label={t('Other tools')} value={client} onChange={(value) => chooseClient(value as AiClient)}
          options={otherAiClients.map((id) => ({ value: id, label: t(aiClientNames[id]) }))}/> : null}
      </fieldset>

      {loading ? <p role="status">{t('Loading connection options…')}</p> : !canConfigure && !canUseExistingApp
        ? <p className="hint">{t('Ask an administrator to set up a connection for your device group.')}</p> : status ? <>
        <fieldset className="ai-setup-section ai-connection-form" disabled={busy}>
          <legend className="sr-only">{t('Set up access')}</legend>
          {requiresLocalConnection ? <p className="hint">{t('DeepSeek Harness currently uses the local connection. Its MCP client does not support this server’s OAuth sign-in.')}</p> : serverReady ? <>
            {groups.length > 1 ? <Field id="ai-group" label={t('Device group')} value={groupId} onChange={(value) => { setGroupId(value); reset(); }}
              placeholder={t('Choose a group')} options={groups.map((group) => ({ value: group.id, label: group.name }))}/> : null}
            {!groups.length ? <p className="hint">{t('Create a device group before connecting a tool.')}</p> : null}
            {compatibleApps.length > 1 && canUseExistingApp ? <Field id="ai-application" label={t('Application')} value={selectedApp?.id ?? ''}
              onChange={(value) => { setApplicationId(value); reset(); }}
              options={compatibleApps.map((app) => ({ value: app.id, label: app.name }))}/> : null}
            {selectedGroup ? <label className="ai-consent">
              <input type="checkbox" checked={consent} onChange={(event) => setConsent(event.target.checked)}/>
              <span>{t(access === 'recordings'
                ? 'Allow this tool to read and download current and future recordings in {group}.'
                : 'Allow this tool to view the device and recording lists in {group}.', { group: selectedGroup.name })}</span>
            </label> : null}
            <div className="ai-setup-actions">
              <Button type="button" readOnlySafe={canUseExistingApp} disabled={!canPrepare} onClick={() => void prepare(connectLabel === 'Add to Codex')}>{t(busy ? 'Preparing connection…' : connectLabel)}</Button>
              {connectLabel === 'Add to Codex' ? <CodexQuickstartGuide locale={locale} t={t}/> : null}
            </div>
            <details className="recording-disclosure ai-mcp-advanced">
              <summary>{t('Advanced settings')}</summary>
              <Field id="ai-access" label={t('Recording access')} value={access}
                onChange={(value) => { setAccess(value === 'metadata' ? 'metadata' : 'recordings'); reset(); }}
                options={[
                  ...(canReadAudio ? [{ value: 'recordings', label: t('Read and process recordings') }] : []),
                  { value: 'metadata', label: t('Browse recording lists') },
                ]}/>
              {connectLabel === 'Add to Codex' ? <div className="ai-setup-actions"><Button type="button" kind="secondary" disabled={!canPrepare} onClick={() => void prepare(false)}>{t('Manual configuration')}</Button></div> : null}
            </details>
          </> : <p className="hint">{t('Complete step 1 to generate the connection configuration.')}</p>}
        </fieldset>

        {setup ? <section className="ai-setup-section ai-setup-result" aria-label={t('Connection configuration')}>
          <div className="ai-status-line">
            <Icon name={setup.kind === 'local' && setup.plan.installation ? 'check' : 'code'} size={17}/>
            <div>
              <strong>{t(setup.kind === 'local' && setup.plan.installation ? 'Codex configuration installed' : 'Configuration ready — client connection not yet verified')}</strong>
              {setup.kind === 'local' && setup.plan.installation ? <p>{t('Local server check passed. Open a new Codex chat to test it there.')}</p> : null}
            </div>
          </div>
          {setup.kind === 'remote' ? <RemoteToolSetup t={t} client={client} url={setup.url} scopes={setup.scopes} name={setup.name}
            applicationName={setup.applicationName} copy={(value) => void copy(value)}/> : <>
            {!setup.plan.installation ? <p>{t(localSetupHints[client] ?? (setup.plan.install_command
              ? 'Run the setup command in the terminal on this computer.' : 'Merge the server entry into the settings for your AI tool.'))}</p> : null}
            {client === 'openclaw' ? <p>{t('Stop the OpenClaw Gateway during setup, then start it again after signing in.')}</p> : null}
            <div className="ai-setup-actions">
              {!setup.plan.installation ? <Button type="button" readOnlySafe kind="secondary" icon="copy" onClick={() => void copy(setup.plan.install_command ?? setup.plan.configuration)}>
                {t(setup.plan.install_command ? 'Copy setup command' : 'Copy configuration')}
              </Button> : null}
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
        <Button type="button" readOnlySafe kind="secondary" onClick={() => continueTo(3)}>{t(access === 'recordings' ? 'Continue to recording analysis' : 'Continue to verification')}</Button>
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
