import assert from 'node:assert/strict';
import test from 'node:test';
import type { DeviceStatus, SemanticProtocolSession } from '@voicecan/device-core';
import { bindMaintenanceCommands } from '../src/maintenance-session.js';

test('Wi-Fi settings wait for the background status read to drain', async () => {
  const calls: string[] = [];
  const backgroundRead = Promise.withResolvers<DeviceStatus>();
  const disconnected = { wifiConfigured: false } as DeviceStatus;
  const connected = { wifiConfigured: true } as DeviceStatus;
  const session = {
    getStatus: async () => {
      calls.push('read');
      return calls.length === 1 ? backgroundRead.promise : connected;
    },
    configureWifi: async () => { calls.push('configure'); },
  } as unknown as SemanticProtocolSession;
  const maintenance = bindMaintenanceCommands(session, disconnected, new Uint8Array());

  const read = maintenance.refresh();
  const configure = maintenance.configureWifi({ ssid: 'fixture', password: '', encryption: 'open' });
  await Promise.resolve();
  assert.deepEqual(calls, ['read']);
  backgroundRead.resolve(disconnected);
  assert.equal(await read, disconnected);
  assert.equal(await configure, connected);
  assert.equal(maintenance.status, connected);
  assert.deepEqual(calls, ['read', 'configure', 'read']);
});

test('a failed background read releases the queue for the Wi-Fi write', async () => {
  let reads = 0;
  const connected = { wifiConfigured: true } as DeviceStatus;
  const session = {
    getStatus: async () => {
      if (++reads === 1) throw new Error('RESPONSE_MISMATCH');
      return connected;
    },
    configureWifi: async () => {},
  } as unknown as SemanticProtocolSession;
  const maintenance = bindMaintenanceCommands(session, { wifiConfigured: false } as DeviceStatus, new Uint8Array());
  const failedRead = assert.rejects(maintenance.refresh(), /RESPONSE_MISMATCH/);
  const configure = maintenance.configureWifi({ ssid: 'fixture', password: '', encryption: 'open' });
  await failedRead;
  assert.equal(await configure, connected);
});

test('the bound credential is used for server setup and cleared even when disconnect fails', async () => {
  const token = Uint8Array.of(1, 2, 3);
  let serverConfigured = false;
  const session = {
    configureServer: async ({ wssUrl, token: supplied }: { wssUrl: string; token: Uint8Array }) => {
      assert.equal(wssUrl, 'ws://192.0.2.1:8790/device/v1/ws');
      assert.deepEqual(supplied, Uint8Array.of(1, 2, 3));
      serverConfigured = true;
    },
    close: async () => { throw new Error('DISCONNECT_FAILED'); },
  } as unknown as SemanticProtocolSession;
  const maintenance = bindMaintenanceCommands(session, { wifiConfigured: true } as DeviceStatus, token);

  await maintenance.configureServer('ws://192.0.2.1:8790/device/v1/ws');
  assert.equal(serverConfigured, true);
  await assert.rejects(maintenance.close(), /DISCONNECT_FAILED/);
  assert.deepEqual(token, new Uint8Array(3));
});

test('a stop that the device already carried out is confirmed by its status instead of reported as failed', async () => {
  let reads = 0;
  const stopped = { recording: false, wifiConfigured: true } as DeviceStatus;
  const session = {
    controlRecording: async () => { throw new Error('RESPONSE_MISMATCH'); },
    getStatus: async () => { reads += 1; return stopped; },
  } as unknown as SemanticProtocolSession;
  const maintenance = bindMaintenanceCommands(session, { recording: true, wifiConfigured: true } as DeviceStatus, new Uint8Array());

  assert.equal(await maintenance.control({ kind: 'recording', action: 'stop' }), stopped);
  assert.equal(reads, 1);
  assert.equal(maintenance.status, stopped);
});

test('a rejected stop that leaves the device recording still fails', async () => {
  const stillRecording = { recording: true, wifiConfigured: true } as DeviceStatus;
  const session = {
    controlRecording: async () => { throw new Error('RECORDING_COMMAND_REJECTED'); },
    getStatus: async () => stillRecording,
  } as unknown as SemanticProtocolSession;
  const maintenance = bindMaintenanceCommands(session, stillRecording, new Uint8Array());
  await assert.rejects(maintenance.control({ kind: 'recording', action: 'stop' }), /RECORDING_COMMAND_REJECTED/);
});

test('only stop re-checks device state so other control failures stay visible', async () => {
  const session = {
    controlRecording: async () => { throw new Error('RESPONSE_MISMATCH'); },
    getStatus: async () => ({ recording: false, wifiConfigured: true }) as DeviceStatus,
  } as unknown as SemanticProtocolSession;
  const maintenance = bindMaintenanceCommands(session, { recording: false, wifiConfigured: true } as DeviceStatus, new Uint8Array());
  await assert.rejects(maintenance.control({ kind: 'recording', action: 'start', maxDurationMinutes: 0 }), /RESPONSE_MISMATCH/);
});
