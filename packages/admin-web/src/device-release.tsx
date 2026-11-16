import { useContext, useEffect, useRef, useState } from 'react';
import type { FormEvent } from 'react';
import { api, errorMessage } from './api.js';
import { errorCopy, LocaleContext } from './i18n.js';
import { Button, Field, ReadOnlyActions, ResourcePicker } from './ui.js';
import type { Translate } from './ui.js';
import { prepareRelease, releaseDeviceNearby, type ReleasePrepared, type ReleaseStage } from './device-release-transfer.js';

export type ReleaseTarget = { id: string; name: string };
type ReleaseGrant = { id: string; expires_at: string; transfer_token: string; device: { id: string; display_name?: string | null; sn?: string | null } };

export function DeviceReleaseFlow({ t, target, initialDeviceId = '', onReleased, onClose }: {
  t: Translate; target?: ReleaseTarget; initialDeviceId?: string; onReleased?: () => void; onClose: () => void;
}) {
  const locale = useContext(LocaleContext);
  const readOnly = useContext(ReadOnlyActions);
  const dialog = useRef<HTMLDialogElement>(null);
  const request = useRef<AbortController | null>(null);
  const confirmRequest = useRef<AbortController | null>(null);
  const [selectedDevice, setSelectedDevice] = useState(initialDeviceId);
  const [reason, setReason] = useState('');
  const [acknowledged, setAcknowledged] = useState(false);
  const [grant, setGrant] = useState<ReleaseGrant>();
  const [busy, setBusy] = useState(false);
  const [confirming, setConfirming] = useState<ReleaseStage>();
  const [releasedId, setReleasedId] = useState('');
  const [clearDeviceData, setClearDeviceData] = useState(false);
  const [dataCleared, setDataCleared] = useState(false);
  const [error, setError] = useState('');
  const [prepared, setPrepared] = useState<ReleasePrepared>();
  const [prepareError, setPrepareError] = useState('');
  const deviceId = target?.id ?? selectedDevice;

  useEffect(() => {
    const controller = new AbortController();
    void prepareRelease({ signal: controller.signal }).then(
      (value) => { if (!controller.signal.aborted) setPrepared(value); },
      () => { if (!controller.signal.aborted) setPrepareError('Could not prepare Bluetooth on this page. Reload and try again.'); },
    );
    return () => controller.abort();
  }, []);
  const canSubmit = Boolean(deviceId && reason.trim() && acknowledged && !busy && !grant && !readOnly);

  useEffect(() => {
    const element = dialog.current;
    const trigger = document.activeElement;
    element?.showModal();
    return () => {
      request.current?.abort();
      confirmRequest.current?.abort();
      element?.close();
      if (element && trigger instanceof HTMLElement && trigger.isConnected) trigger.focus();
    };
  }, []);

  async function createGrant(event: FormEvent<HTMLFormElement>): Promise<void> {
    event.preventDefault();
    if (!canSubmit || request.current) return;
    const controller = new AbortController();
    request.current = controller;
    setBusy(true);
    setError('');
    try {
      const result = await api<ReleaseGrant>(`/devices/${encodeURIComponent(deviceId)}/transfer-out-sessions`, {
        method: 'POST',
        body: JSON.stringify({ allowed_origin: location.origin, reason: reason.trim() }),
        signal: controller.signal,
      });
      if (!controller.signal.aborted) setGrant(result);
    } catch (cause) {
      if (!controller.signal.aborted) setError(errorMessage(cause));
    } finally {
      request.current = null;
      if (!controller.signal.aborted) setBusy(false);
    }
  }

  async function confirmNearby(): Promise<void> {
    if (!grant || !prepared || confirmRequest.current) return;
    const controller = new AbortController();
    confirmRequest.current = controller;
    setError('');
    setConfirming('select_device');
    try {
      // Confirmed over Bluetooth from this dialog: the operator never leaves
      // Admin for the standalone device page.
      const released = await releaseDeviceNearby({
        prepared: prepared!, transferToken: grant.transfer_token, clearDeviceData,
        onStage: (stage) => { if (!controller.signal.aborted) setConfirming(stage); },
        signal: controller.signal,
      });
      if (!controller.signal.aborted) { setReleasedId(released.deviceId); setDataCleared(released.recordingsErased); onReleased?.(); }
    } catch (cause) {
      if (!controller.signal.aborted) setError(errorMessage(cause));
    } finally {
      confirmRequest.current = null;
      if (!controller.signal.aborted) setConfirming(undefined);
    }
  }

  const stageLabel: Record<ReleaseStage, string> = {
    preparing: 'Loading device support…',
    select_device: 'Select the nearby device in the browser Bluetooth chooser.',
    claim: 'Checking the release grant…',
    unbind: 'Release confirmed by the device…',
    complete: 'Saving the release…',
  };
  const alert = error ? <p role="alert" className="inline-alert inline-alert-error">{t(errorCopy(error))}</p> : null;

  // The released device is identified by name and serial number: the internal id
  // means nothing to the operator.
  const releasedName = grant?.device.display_name ?? target?.name ?? '';
  const releasedSerial = grant?.device.sn ?? '';
  const releasedLabel = releasedSerial ? `${releasedName || t('Device')} (${releasedSerial})` : releasedName || releasedId;

  const content = releasedId
    ? <div className="device-release-grant" role="status">
        <h3>{t('Device released safely')}</h3>
        <p>{dataCleared ? t('Device {device} was released and its local files were erased. Recordings kept on this server are unchanged.', { device: releasedLabel }) : t('Device {device} was released. Recordings and audit history were preserved.', { device: releasedLabel })}</p>
        <div className="form-actions device-release-actions">
          <Button type="button" onClick={onClose}>{t('OK')}</Button>
        </div>
      </div>
    : grant ? <div className="device-release-grant">
        <p>{t('You are releasing {device} ({serial}) from this server, please keep the device on and nearby. Grant expires in 5 minutes.', { device: grant.device.display_name ?? target?.name ?? grant.device.sn ?? '', serial: grant.device.sn ?? '' })}</p>
        <label className="acknowledgement">
          <input type="checkbox" checked={clearDeviceData} disabled={Boolean(confirming) || Boolean(readOnly)} onChange={(event) => setClearDeviceData(event.target.checked)}/>
          <span><strong>{t('Clear the data stored on the device')}</strong><small>{t('All recording files on the device are erased after the release. This cannot be undone and does not touch files already synced to this server.')}</small></span>
        </label>
        {alert}
        {confirming ? <p className="binding-helper" role="status">{t(stageLabel[confirming])}</p> : null}
        {prepareError ? <p role="alert" className="inline-alert inline-alert-error">{t(prepareError)}</p> : null}
        <div className="form-actions device-release-actions">
          <Button type="button" kind="secondary" onClick={onClose}>{t('Cancel')}</Button>
          <Button type="button" kind="danger" disabled={Boolean(confirming) || Boolean(readOnly) || !prepared} onClick={() => void confirmNearby()}>{t(confirming ? 'Confirming…' : prepared ? 'Confirm' : 'Loading device support…')}</Button>
        </div>
      </div>
    : <form className="form-grid" aria-busy={busy} onSubmit={(event) => void createGrant(event)}>
        {!target ? <ResourcePicker id="release-device" label={t('Device')} endpoint="/devices" value={deviceId}
          onChange={(value) => { setSelectedDevice(value); setAcknowledged(false); setError(''); }} t={t} required disabled={busy || Boolean(readOnly)}/> : null}
        <Field id="release-reason" label={t('Release reason')} value={reason} onChange={setReason} maxLength={256} wide required disabled={busy || Boolean(readOnly)}/>
        <label className="acknowledgement field-wide">
          <input type="checkbox" checked={acknowledged} disabled={busy || Boolean(readOnly)} onChange={(event) => setAcknowledged(event.target.checked)}/>
          <span><strong>{t('I understand the impact')}</strong><small>{t('Recordings remain stored. Existing successful webhook deliveries cannot be recalled.')}</small></span>
        </label>
        {error ? <div className="field-wide">{alert}</div> : null}
        <div className="form-actions field-wide device-release-actions">
          <Button type="button" kind="secondary" disabled={busy} onClick={onClose}>{t('Cancel')}</Button>
          <Button id="create-release" type="submit" kind="danger" disabled={!canSubmit}>
            {t(busy ? 'Creating release grant…' : 'Continue')}
          </Button>
        </div>
      </form>;

  return <dialog ref={dialog} className="add-device-dialog device-release-dialog"
    aria-labelledby="device-release-title"
    onCancel={(event) => { event.preventDefault(); if (!busy && !confirming) onClose(); }}>
    <header className="add-device-dialog-heading">
      <h2 id="device-release-title">{t('Release device')}</h2>
      <Button type="button" kind="ghost" icon="close" aria-label={t('Close')} autoFocus disabled={busy || Boolean(confirming)} onClick={onClose}/>
    </header>
    <div className="add-device-dialog-body">{content}</div>
  </dialog>;
}
