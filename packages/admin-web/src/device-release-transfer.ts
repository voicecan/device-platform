import { loadBrowserPrivateCore } from '@voicecan/device-core/browser';
import { VoicecanDeviceClient, WebBluetoothTransportFactory } from '@voicecan/device-web';
import type { ProvisioningBroker, TransferOutBroker } from '@voicecan/device-web';
import type { SemanticProtocolFactory } from '@voicecan/device-core';
import { api } from './api.js';

// Same service as the standalone device page; the advertised UUID comes from the
// server settings so a deployment can rename the BLE advertisement.
const serviceUuid = '00001a10-0000-1000-8000-00805f9b34fb';
const writeCharacteristicUuid = '00002dd1-0000-1000-8000-00805f9b34fb';
const notifyCharacteristicUuid = '00002dd0-0000-1000-8000-00805f9b34fb';

export type ReleaseStage = 'preparing' | 'select_device' | 'claim' | 'unbind' | 'complete';

type ClaimResponse = {
  id: string; device_id: string; manufacturer: string; serial_number: string;
  continuation_token: string; sealed_device_token: string; algorithm: 'RSA-OAEP-256';
};

// transferOut() never provisions, but the client requires a provisioning broker.
const unusedProvisioningBroker: ProvisioningBroker = {
  claim: () => Promise.reject(new Error('PROVISIONING_UNUSED')),
  reportProgress: () => Promise.resolve(),
  waitForOnline: () => Promise.resolve(false),
};

export type ReleasePrepared = { client: VoicecanDeviceClient; bleServiceUuid: string };

/**
 * Loads the protocol core and the deployment's BLE UUID ahead of the click. Both
 * are needed before Web Bluetooth may open its chooser: the chooser has to be
 * requested from the click itself, without an await in between.
 */
export async function prepareRelease(input: { coreModuleUrl?: string; signal?: AbortSignal }): Promise<ReleasePrepared> {
  const settings = await api<{ ble_service_uuid: string }>('/settings/device-access', input.signal ? { signal: input.signal } : {});
  const protocol = await loadBrowserPrivateCore(() => import(/* @vite-ignore */ input.coreModuleUrl ?? '/sdk/private/semantic_core.js'));
  return { client: createClient(protocol, settings.ble_service_uuid), bleServiceUuid: settings.ble_service_uuid };
}

function createClient(protocol: SemanticProtocolFactory, bleServiceUuid: string): VoicecanDeviceClient {
  const transport = new WebBluetoothTransportFactory({
    advertisedServiceUuid: bleServiceUuid || serviceUuid,
    serviceUuid, writeCharacteristicUuid, notifyCharacteristicUuid,
  });
  return new VoicecanDeviceClient({ provisioningToken: 'transfer-out', broker: unusedProvisioningBroker, protocol, transport });
}

/**
 * Confirms a release grant over Bluetooth from Admin. Must be called directly
 * from a user gesture: requestDevice() runs before the first await.
 */
export async function releaseDeviceNearby(input: {
  prepared: ReleasePrepared; transferToken: string; clearDeviceData?: boolean;
  onStage(stage: ReleaseStage): void; signal?: AbortSignal;
}): Promise<{ deviceId: string; recordingsErased: boolean }> {
  const transferSessionId = input.transferToken.split('.')[0] ?? '';
  if (!transferSessionId || !input.transferToken.includes('.')) throw new Error('TRANSFER_OUT_TOKEN_INVALID');
  input.onStage('select_device');
  const selected = await input.prepared.client.requestDevice();
  const broker: TransferOutBroker = {
    claim: async ({ transferToken, publicKeyJwk }) => {
      input.onStage('claim');
      const claimed = await api<ClaimResponse>(`/transfer-out-sessions/${encodeURIComponent(transferSessionId)}/claim`, {
        method: 'POST', body: JSON.stringify({ transfer_token: transferToken, public_key_jwk: publicKeyJwk }),
      });
      return {
        transferSessionId: claimed.id, continuationToken: claimed.continuation_token, deviceId: claimed.device_id,
        manufacturer: claimed.manufacturer, serialNumber: claimed.serial_number,
        sealedDeviceToken: claimed.sealed_device_token, algorithm: claimed.algorithm,
      };
    },
    complete: async ({ transferSessionId: id, continuationToken, serialNumber, result, failureCode }) => {
      input.onStage('complete');
      await api(`/transfer-out-sessions/${encodeURIComponent(id)}/complete`, {
        method: 'POST', body: JSON.stringify({ continuation_token: continuationToken, serial_number: serialNumber, result, ...(failureCode ? { failure_code: failureCode } : {}) }),
      });
    },
  };
  input.onStage('unbind');
  const released = await selected.transferOut({
    transferToken: input.transferToken, broker,
    ...(input.clearDeviceData ? { eraseUserData: true } : {}),
    ...(input.signal ? { signal: input.signal } : {}),
  });
  return { deviceId: released.deviceId, recordingsErased: released.recordingsErased };
}
