import { useEffect, useRef, useState, type FormEvent } from 'react';
import type { WifiSettings } from './connect-device-network.js';
import { connectionAdvice, connectionChecks, checkLabels, stageLabels, type ConnectionEvent, type NetworkCheckState } from './connection-diagnostics.js';
import { Button, Field, Icon, Select, type Translate } from './ui.js';

type Props = {
  name: string;
  t: Translate;
  bluetooth: boolean;
  bluetoothConnecting: boolean;
  busy: boolean;
  events: ConnectionEvent[];
  onClose(): void;
  onConnect(settings: WifiSettings): Promise<void>;
};

export function DeviceWifiDialog({ name, t, bluetooth, bluetoothConnecting, busy, events, onClose, onConnect }: Props) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [ssid, setSsid] = useState('');
  const [password, setPassword] = useState('');
  const [encryption, setEncryption] = useState<WifiSettings['encryption']>('wpa2');
  const [passwordVisible, setPasswordVisible] = useState(false);
  const [submitted, setSubmitted] = useState(false);
  const [connecting, setConnecting] = useState(false);

  useEffect(() => {
    const element = dialog.current;
    const opener = document.activeElement;
    element?.showModal();
    return () => {
      element?.close();
      if (opener instanceof HTMLElement) opener.focus();
    };
  }, []);

  const latest = submitted ? events.at(-1) : undefined;
  const confirmed = latest?.stage === 'server_connected' && latest.state === 'done';
  const failed = latest?.state === 'failed' ? latest : undefined;
  const networkStart = submitted ? events.findIndex((event) => event.stage === 'prepare_network') : -1;
  const networkEvents = networkStart >= 0 ? events.slice(networkStart) : [];
  const checks = connectionChecks(networkEvents);
  const bluetoothState: NetworkCheckState = networkStart >= 0 || (!failed && bluetooth) ? 'connected'
    : failed ? 'failed' : connecting || bluetoothConnecting ? 'checking' : 'waiting';
  const wifiState: NetworkCheckState = failed?.code === 'WIFI_SETTINGS_REJECTED_NETWORK_CONNECTED' || (failed && networkStart >= 0 && checks.wifi === 'waiting') ? 'failed'
    : networkStart >= 0 && checks.wifi === 'waiting' ? 'checking' : checks.wifi;
  const steps = [
    { label: 'Connect Bluetooth', state: bluetoothState },
    { label: 'Device Wi-Fi connection', state: wifiState },
    { label: 'Device connection to server', state: checks.server },
  ];

  useEffect(() => { if (confirmed) setPassword(''); }, [confirmed]);

  const submit = async (event: FormEvent<HTMLFormElement>): Promise<void> => {
    event.preventDefault();
    if (busy || connecting || confirmed || !ssid.trim()) return;
    setSubmitted(true);
    setConnecting(true);
    setPasswordVisible(false);
    try { await onConnect({ ssid: ssid.trim(), password: encryption === 'open' ? '' : password, encryption }); }
    finally { setConnecting(false); }
  };

  const passwordAction = t(passwordVisible ? 'Hide Wi-Fi password' : 'Show Wi-Fi password');
  return <dialog id="device-wifi-dialog" ref={dialog} className="add-device-dialog device-wifi-dialog" aria-labelledby="device-wifi-title" aria-describedby="device-wifi-description"
    onCancel={(event) => { event.preventDefault(); if (!connecting) onClose(); }}>
    <header className="add-device-dialog-heading">
      <h2 id="device-wifi-title">{t('Configure Wi-Fi')}</h2>
      <Button kind="ghost" icon="close" aria-label={t('Close')} disabled={connecting} onClick={onClose}/>
      <p id="device-wifi-description">{t('Choose a Wi-Fi network that lets {device} reach this server.', { device: name })}</p>
    </header>
    <form className="device-wifi-form" onSubmit={(event) => void submit(event)}>
      {submitted || bluetoothConnecting ? <section className="device-wifi-progress" aria-labelledby="device-wifi-progress-title">
        <h3 id="device-wifi-progress-title">{t('Connection progress')}</h3>
        <ol>
          {steps.map(({ label, state }) => <li key={label} data-state={state} aria-current={state === 'checking' ? 'step' : undefined}>
            <span className="device-wifi-step-icon" aria-hidden="true">{state === 'connected' ? <Icon name="check" size={14}/> : state === 'failed' ? <Icon name="close" size={14}/> : null}</span>
            <strong>{t(label)}</strong><span>{t(checkLabels[state])}</span>
          </li>)}
        </ol>
        {connecting && !failed && !confirmed ? <p className="device-wifi-current" role="status">
          <strong>{t(latest ? stageLabels[latest.stage] : 'Connecting…')}</strong>
          {' · '}{t(latest?.stage === 'select_device' ? 'Select your device in the browser Bluetooth chooser.' : latest?.stage === 'wait_server' ? 'Waiting up to 60 seconds for this server to receive the device connection.' : 'Keep this page open while this step completes.')}
        </p> : null}
        {failed ? <div className="inline-alert inline-alert-error" role="alert">
          <strong>{t('Connection did not complete')} · {t(stageLabels[failed.stage])}</strong>
          <p>{t(failed.code === 'WIFI_SETTINGS_REJECTED_NETWORK_CONNECTED'
            ? 'The device kept its current network. Check the new Wi-Fi name, security and password before retrying.'
            : connectionAdvice(failed.code ?? 'CONNECTION_FAILED'))}</p>
          {failed.code ? <code>{failed.code}</code> : null}
        </div> : null}
        {confirmed ? <div className="inline-alert inline-alert-success" role="status">{t('The server confirmed this device online. You can now sync recordings.')}</div> : null}
      </section> : null}
      {!connecting && !confirmed ? <div className="device-wifi-fields">
        <Field id="device-wifi-ssid" label={t('Wi-Fi name')} value={ssid} onChange={setSsid} maxLength={32} required/>
        <div className="field">
          <label className="field-label" htmlFor="device-wifi-security">{t('Security')}</label>
          <Select id="device-wifi-security" ariaLabel={t('Security')} value={encryption} onChange={(value) => setEncryption(value as WifiSettings['encryption'])} options={[{ value: 'wpa2', label: 'WPA2' }, { value: 'wpa3', label: 'WPA3' }, { value: 'open', label: t('Open network') }]}/>
        </div>
        {encryption !== 'open' ? <div className="field device-wifi-password-field">
          <label className="field-label" htmlFor="device-wifi-password">{t('Wi-Fi password')}</label>
          <div className="device-wifi-password-input">
            <input id="device-wifi-password" type={passwordVisible ? 'text' : 'password'} value={password}
              onChange={(event) => setPassword(event.currentTarget.value)} maxLength={32}
              autoComplete="off" autoCapitalize="none" autoCorrect="off" spellCheck={false}/>
            <button type="button" aria-label={passwordAction} title={passwordAction} aria-controls="device-wifi-password"
              onClick={() => setPasswordVisible((visible) => !visible)}>
              <Icon name={passwordVisible ? 'eye-off' : 'eye'} size={18}/>
            </button>
          </div>
        </div> : null}
      </div> : null}
      <div className="form-actions device-wifi-actions">
        <Button type="button" kind={confirmed ? 'primary' : 'secondary'} disabled={connecting} onClick={onClose}>{t(confirmed ? 'Done' : 'Cancel')}</Button>
        {!confirmed ? <Button type="submit" disabled={busy || connecting || !ssid.trim()}>{t(connecting ? 'Connecting…' : failed ? 'Retry connection' : 'Start connection')}</Button> : null}
      </div>
    </form>
  </dialog>;
}
