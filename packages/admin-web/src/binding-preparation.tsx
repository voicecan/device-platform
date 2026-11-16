import { useEffect, useRef, useState } from 'react';
import { api } from './api.js';
import { selectBindingGroup } from './binding-preparation-state.js';
import { Button, collectionOf, CredentialBackupWarning, DeviceWsCandidatePicker, Field, Select } from './ui.js';
import type { DeviceWsCandidate, Translate } from './ui.js';

type Group = { id: string; name: string };

function BindingOwnership({ value, onChange, locked, t }: { value: string; onChange: (value: string) => void; locked: boolean; t: Translate }) {
  const [groups, setGroups] = useState<readonly Group[]>([]);
  const [state, setState] = useState<'loading' | 'ready' | 'error'>('loading');
  const [attempt, setAttempt] = useState(0);
  const selection = useRef({ value, locked });
  selection.current = { value, locked };
  useEffect(() => {
    let active = true;
    setState('loading');
    void api('/user-groups').then((data) => {
      if (!active) return;
      const loaded = collectionOf(data).map((group) => ({ id: String(group.id), name: String(group.name) }));
      setGroups(loaded); setState('ready');
      const current = selection.current;
      if (!current.locked && !current.value) {
        const next = selectBindingGroup(loaded, '');
        if (next) onChange(next);
      }
    }, () => { if (active) setState('error'); });
    return () => { active = false; };
  }, [attempt, onChange]);
  if (state === 'loading') return <p className="binding-helper" role="status">{t('Preparing device ownership…')}</p>;
  if (state === 'error') return <div className="inline-alert inline-alert-error" role="alert"><p>{t('Could not load device ownership. Try again.')}</p><Button kind="secondary" onClick={() => setAttempt((current) => current + 1)}>{t('Try again')}</Button></div>;
  if (groups.length === 0) return <p className="inline-alert" role="status">{t('Create a group in Organization before connecting a device.')}</p>;
  const selected = groups.find((group) => group.id === value);
  if (groups.length === 1 && selected) return null;
  return <Field id="provision-group" label={t('Who should own this device?')} hint={t('Only members of the selected group can access its recordings.')} required>
    <Select id="provision-group" value={value} options={groups.map((group) => ({ value: group.id, label: group.name }))} onChange={onChange} disabled={locked} ariaLabel={t('Who should own this device?')} placeholder={t('Choose a group')}/>
  </Field>;
}

const bindingAddressHelp: Readonly<Record<string, string>> = {
  INVALID_DEVICE_WS_URL: 'Enter a WebSocket address that the device can reach, such as the server’s local network address or a public domain.',
  DEVICE_WS_LOOPBACK: 'This address only works on the server computer. Choose a detected local network address or enter the device gateway address.',
  DEVICE_WS_LISTENER_UNREACHABLE: 'The server is only listening on another address. On the server computer, set VOICECAN_HOST to 0.0.0.0 and restart the service, or enter a reachable gateway address.',
  DEVICE_WS_ADDRESS_UNAVAILABLE: 'No local network address was detected. Connect the server computer to the device’s network, then check again, or enter a device gateway address.',
  SERVER_ONLINE_TIMEOUT: 'The server could not confirm the device connection. Connect the device and server computer to the same network and check for firewall or guest network restrictions, then start a new binding.',
  BINDING_EXPIRED: 'This task authorization has expired. Start a new task to continue. The saved device credential and recordings are preserved.',
};

export function BindingServerIssue({ t, issue, onRetry, onRebind, activeNativeTask }: { t: Translate; issue?: string | null; onRetry?: () => void; onRebind?: () => void; activeNativeTask?: boolean }) {
  return <div className="inline-alert inline-alert-error" role="alert">
    <p>{t(bindingAddressHelp[issue ?? ''] ?? 'Could not prepare the server connection. Try again.')}</p>
    {activeNativeTask ? <p>{t('Stop the current attempt in the app before starting a new binding.')}</p> : null}
    {onRebind ? <Button kind="secondary" onClick={onRebind}>{t('Bind again with a new address')}</Button> : null}
    {onRetry ? <Button kind="secondary" onClick={onRetry}>{t('Check server address again')}</Button> : null}
  </div>;
}

export function BindingPreparation({ onNavigateDevice, t, appPath, localBluetooth, locked, groupId, setGroupId, serial, setSerial, deviceWsUrl, setDeviceWsUrl, candidates, preparedIntent, reviewAddress, canExportBackup, networkMode, setNetworkMode, ready, busy, settingsError, addressIssue, onRetrySettings, onRebind, onStart }: {
  onNavigateDevice: (id: string) => void; t: Translate; appPath: boolean; localBluetooth: boolean; locked: boolean;
  groupId: string; setGroupId: (value: string) => void; serial: string; setSerial: (value: string) => void;
  deviceWsUrl: string; setDeviceWsUrl: (value: string) => void; candidates: readonly DeviceWsCandidate[];
  preparedIntent: boolean; reviewAddress: boolean; canExportBackup: boolean; networkMode: 'ask' | 'existing'; setNetworkMode: (value: 'ask' | 'existing') => void;
  ready: boolean; busy: boolean; settingsError: boolean; addressIssue?: string | null; onRetrySettings: () => void;
  onRebind: (() => void) | undefined;
  onStart: () => void;
}) {
  const advancedOptions = useRef<HTMLDetailsElement>(null);
  const needsServerAddress = Boolean(addressIssue) || reviewAddress;
  useEffect(() => {
    if (needsServerAddress && advancedOptions.current) advancedOptions.current.open = true;
  }, [needsServerAddress]);

  return <section className="flow-stage binding-preparation">
    <header className="binding-intro"><h2>{t('Add a new device')}</h2><p>{t('Turn on your device and keep it nearby. We will guide you through the network setup.')}</p></header>
    <form className="provision-form binding-form" onSubmit={(event) => event.preventDefault()}>
      <BindingOwnership value={groupId} onChange={setGroupId} locked={locked} t={t}/>
      {settingsError || addressIssue ? <BindingServerIssue t={t} issue={addressIssue ?? null} onRetry={onRetrySettings}/> : null}
      <div className="binding-start-actions"><Button id={appPath ? 'prepare-native-binding' : 'create-provision'} icon={appPath ? 'device' : 'provision'} disabled={busy || !groupId || !deviceWsUrl.trim() || !ready || Boolean(addressIssue)} onClick={onStart}>{t(busy ? 'Preparing connection…' : appPath ? 'Continue on phone' : localBluetooth ? 'Connect Bluetooth' : 'Open connection page')}</Button><p>{t('Backup and server setup run automatically. Keep this page open until connected.')}</p></div>
      <details className="binding-options" ref={advancedOptions}>
        <summary>{t('Advanced options and diagnostics')}</summary>
        <div className="binding-options-panel">
          <section className="binding-option-section">
            <h3>{t('Advanced settings')}</h3>
            <Field id="provision-sn" label={t('Expected serial (optional)')} hint={t('Use the serial printed on the device to reduce nearby-device mistakes.')} value={serial} onChange={setSerial} disabled={locked}/>
            {!preparedIntent ? <DeviceWsCandidatePicker candidates={candidates} value={deviceWsUrl} onChange={setDeviceWsUrl} t={t} canExportBackup={canExportBackup} showBackupWarning={false}/> : null}
            <Field id="provision-device-ws-url" label={t('Device WebSocket URL')} hint={t('Use an address reachable from the device network, for example a LAN IP or public domain.')} type="url" value={deviceWsUrl} onChange={setDeviceWsUrl} required disabled={locked}/>
            {onRebind ? <Button kind="secondary" onClick={onRebind}>{t('Bind again with a new address')}</Button> : null}
            {appPath && !preparedIntent ? <Field id="app-network-mode" label={t('Network setup in app')}><Select id="app-network-mode" value={networkMode} ariaLabel={t('Network setup in app')} options={[{ value: 'ask', label: t('Configure Wi-Fi in app') }, { value: 'existing', label: t('Use the device existing network') }]} onChange={(value) => setNetworkMode(value === 'existing' ? 'existing' : 'ask')}/></Field> : null}
          </section>
          <CredentialBackupWarning t={t} canExport={canExportBackup} showDetails/>
        </div>
      </details>
    </form>
  </section>;
}
