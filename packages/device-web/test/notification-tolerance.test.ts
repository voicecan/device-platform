import assert from 'node:assert/strict';
import test from 'node:test';
import { WebBluetoothTransportFactory } from '../src/index.js';

const serviceUuid = '00001a10-0000-1000-8000-00805f9b34fb';
const writeCharacteristicUuid = '00002dd1-0000-1000-8000-00805f9b34fb';
const notifyCharacteristicUuid = '00002dd0-0000-1000-8000-00805f9b34fb';

async function settle(times = 3): Promise<void> {
  for (let index = 0; index < times; index += 1) await new Promise<void>((resolve) => setImmediate(resolve));
}

type Harness = { reader: { value?: DataView }; writes: Uint8Array[] };

async function withTransport(run: (transport: Awaited<ReturnType<WebBluetoothTransportFactory['requestDevice']>>, harness: Harness) => Promise<void>): Promise<void> {
  const originalNavigator = Object.getOwnPropertyDescriptor(globalThis, 'navigator');
  const writes: Uint8Array[] = [];
  const writer = Object.assign(new EventTarget(), {
    writeValueWithoutResponse: async (value: BufferSource) => {
      writes.push(ArrayBuffer.isView(value) ? new Uint8Array(value.buffer.slice(value.byteOffset, value.byteOffset + value.byteLength)) : new Uint8Array(value.slice(0)));
    },
  });
  const reader = Object.assign(new EventTarget(), { value: undefined as DataView | undefined, startNotifications: async () => reader, stopNotifications: async () => reader });
  const server = { connected: false, disconnect: () => { server.connected = false; }, connect: async () => { server.connected = true; return server; }, getPrimaryService: async () => ({ getCharacteristic: async (uuid: string | number) => String(uuid) === writeCharacteristicUuid || uuid === 0x2dd1 ? writer : reader }) };
  const device = Object.assign(new EventTarget(), { id: 'browser-device-notifications', name: 'CAPSO-NOTIFICATIONS', gatt: server });
  Object.defineProperty(globalThis, 'navigator', { configurable: true, value: { bluetooth: { requestDevice: async () => device } } });
  try {
    const transport = await new WebBluetoothTransportFactory({ serviceUuid, writeCharacteristicUuid, notifyCharacteristicUuid, scanToConnectDelayMs: 0, postConnectDelayMs: 0 }).requestDevice();
    try { await run(transport, { reader, writes }); }
    finally { await transport.close(); }
  } finally {
    if (originalNavigator) Object.defineProperty(globalThis, 'navigator', originalNavigator);
    else Reflect.deleteProperty(globalThis, 'navigator');
  }
}

function notify(harness: Harness, bytes: number[]): void {
  const payload = Uint8Array.from(bytes);
  harness.reader.value = new DataView(payload.buffer, payload.byteOffset, payload.byteLength);
  harness.reader.dispatchEvent(new Event('characteristicvaluechanged'));
}

test('a reply the runtime cannot attribute to the command does not fail the command', async () => {
  await withTransport(async (transport, harness) => {
    const accepted: number[][] = [];
    let calls = 0;
    const exchange = transport.interact(Uint8Array.from([0x01]), (frame) => {
      calls += 1;
      if (calls === 1) throw new Error('RESPONSE_MISMATCH');
      accepted.push([...frame]);
      return { complete: true };
    });
    await settle();

    notify(harness, [0xaa, 0xbb]);
    await settle();
    assert.deepEqual(accepted, []);

    notify(harness, [0x10, 0x20]);
    assert.deepEqual(await exchange, [Uint8Array.from([0x10, 0x20])]);
    assert.deepEqual(accepted, [[0x10, 0x20]]);
  });
});

test('the exchange keeps failing once unrelated replies never stop', async () => {
  await withTransport(async (transport, harness) => {
    const exchange = transport.interact(Uint8Array.from([0x01]), () => { throw new Error('RESPONSE_INCOMPLETE'); });
    const failure = assert.rejects(exchange, /RESPONSE_INCOMPLETE/);
    await settle();
    for (let attempt = 0; attempt < 4; attempt += 1) { notify(harness, [0xaa]); await settle(2); }
    await failure;
  });
});

test('other command failures are surfaced immediately', async () => {
  await withTransport(async (transport, harness) => {
    const exchange = transport.interact(Uint8Array.from([0x01]), () => { throw new Error('DEVICE_REJECTED_COMMAND'); });
    await settle();
    notify(harness, [0xaa]);
    await assert.rejects(exchange, /DEVICE_REJECTED_COMMAND/);
  });
});
