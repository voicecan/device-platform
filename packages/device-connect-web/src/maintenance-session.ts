import type { DeviceControl, DeviceStatus, FirmwarePackage, SemanticProtocolSession, WifiConfiguration } from '@voicecan/device-core';
import { applyMaintenanceControl } from './maintenance-control.js';

export function bindMaintenanceCommands(session: SemanticProtocolSession, initialStatus: DeviceStatus, serverToken: Uint8Array) {
  let status = initialStatus;
  let pending = Promise.resolve();
  let closing: Promise<void> | undefined;

  // A background status read may still be on the wire when a user starts
  // configuring Wi-Fi. Drain it before issuing another command on this session.
  function run<T>(operation: () => Promise<T>): Promise<T> {
    const result = pending.then(() => {
      if (closing) throw new Error('DEVICE_DISCONNECTED');
      return operation();
    });
    pending = result.then(() => undefined, () => undefined);
    return result;
  }

  async function readStatus(): Promise<DeviceStatus> {
    status = await session.getStatus();
    return status;
  }

  /**
   * A stop can be reported as failed after the device already stopped.
   * Confirm the reported device state before turning a stop that took effect
   * into a failure.
   */
  async function applyControl(control: DeviceControl): Promise<DeviceStatus | undefined> {
    try { await applyMaintenanceControl(session, control); return undefined; }
    catch (error) {
      if (control.kind !== 'recording' || control.action !== 'stop') throw error;
      const confirmed = await readStatus().catch(() => undefined);
      if (confirmed && confirmed.recording === false) return confirmed;
      throw error;
    }
  }

  return {
    get status() { return status; },
    refresh: () => run(readStatus),
    control: (control: DeviceControl) => run(async () => {
      const confirmed = await applyControl(control);
      if (confirmed) return confirmed;
      return control.kind === 'power' || control.kind === 'factory_reset' ? status : readStatus();
    }),
    configureWifi: (configuration: WifiConfiguration) => run(async () => {
      await session.configureWifi(configuration);
      return readStatus();
    }),
    configureServer: (wssUrl: string) => run(() => session.configureServer({ wssUrl, token: serverToken })),
    installFirmware: (firmware: FirmwarePackage, onProgress?: (percent: number) => void, signal?: AbortSignal) =>
      run(() => session.installFirmware(firmware, onProgress, signal)),
    close: () => {
      closing ??= Promise.resolve().then(() => session.close()).finally(() => serverToken.fill(0));
      return closing;
    },
  };
}
