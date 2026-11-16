import './style.css';
import { deviceUiErrorText } from '@voicecan/device-ui';
import { DEVICE_CONNECT_PROTOCOL, encodeConnectCallback, mountDeviceConnector } from './index.js';
import type { DeviceConnectCallback, DeviceConnectInit, DeviceConnectLocale, DeviceConnectReady, DeviceConnectRequest, DeviceConnectResponse } from './index.js';
import type { ProvisioningBroker } from '@voicecan/device-web';
import { initialPageLocale, savePageLocale } from './page-locale.js';

const mount = document.querySelector<HTMLElement>('#connect-mount');
const stateLabel = document.querySelector<HTMLElement>('#connection-state');
const errorPanel = document.querySelector<HTMLElement>('#connection-error');
if (!mount || !stateLabel || !errorPanel) throw new Error('CONNECT_PAGE_INVALID');
const connectorMount: HTMLElement = mount;
const connectionStateLabel: HTMLElement = stateLabel;
const connectionErrorPanel: HTMLElement = errorPanel;
const languageSelect = document.querySelector<HTMLSelectElement>('#connect-language');

let initialized = false;
let locale = initialPageLocale();
let languageChosen = false;
let updateConnectorLocale: ((value: DeviceConnectLocale) => void) | undefined;
let connectionState: 'state' | 'connected' | 'selecting' | 'openFromAdmin' = 'state';
let connectionError: unknown;
const provisioningStatusPollMs = 1_000;

const pageText = {
  'zh-CN': {
    title: 'Voicecan 设备绑定', language: '语言', eyebrow: '安全连接设备', state: '等待管理端连接', connected: '安全会话已连接',
    heading: '在这台电脑上绑定附近设备',
    description: '蓝牙操作在当前浏览器中进行。授权和设备归属由你的 Voicecan 平台管理。需要时可在绑定过程中配置网络。',
    waiting: '正在建立安全会话', noSession: '尚未收到绑定任务', openFromAdmin: '请从 Voicecan 管理端打开此页面。',
    startTitle: '选择要绑定的 Voicecan 设备', startDescription: '请在此页面点击按钮，打开浏览器的蓝牙设备选择器。',
    startButton: '选择设备并开始绑定', selecting: '正在选择附近设备', failed: '连接失败',
    footer: '一次性会话 · 凭证不写入 URL · 无第三方脚本',
  },
  en: {
    title: 'Voicecan Device Binding', language: 'Language', eyebrow: 'SECURE DEVICE CONNECTOR', state: 'Waiting for Admin', connected: 'Secure session connected',
    heading: 'Bind a nearby device on this computer',
    description: 'Bluetooth runs only in this browser. Your Voicecan platform controls authorization and device ownership. Configure the network during binding if needed.',
    waiting: 'Establishing a secure session', noSession: 'No binding task received', openFromAdmin: 'Open this page from Voicecan Admin.',
    startTitle: 'Choose a Voicecan device to bind', startDescription: 'Use the button on this page to open the browser’s Bluetooth device picker.',
    startButton: 'Choose device and start binding', selecting: 'Choosing a nearby device', failed: 'Connection failed',
    footer: 'One-time session · No credentials in URLs · No third-party scripts',
  },
} as const;

function renderConnectionState(): void {
  const failed = connectionError !== undefined;
  connectionStateLabel.textContent = pageText[locale][failed ? 'failed' : connectionState];
  connectionStateLabel.classList.toggle('connected', connectionState === 'connected' && !failed);
  connectionErrorPanel.hidden = !failed;
  connectionErrorPanel.textContent = failed ? deviceUiErrorText(locale, connectionError) : '';
}

function applyLocale(nextLocale: DeviceConnectLocale): void {
  locale = nextLocale;
  const text = pageText[locale];
  document.documentElement.lang = locale;
  document.title = text.title;
  if (languageSelect) {
    languageSelect.value = locale;
    languageSelect.setAttribute('aria-label', text.language);
  }
  const values: ReadonlyArray<[string, string]> = [
    ['connect-eyebrow', text.eyebrow], ['connect-title', text.heading], ['connect-description', text.description],
    ['waiting-title', connectionState === 'openFromAdmin' ? text.noSession : text.waiting],
    ['waiting-description', text.openFromAdmin], ['connect-footer', text.footer],
    ['start-title', text.startTitle], ['start-description', text.startDescription], ['start-button', text.startButton],
  ];
  for (const [id, value] of values) { const element = document.getElementById(id); if (element) element.textContent = value; }
  const spinner = document.querySelector<HTMLElement>('.waiting-card .spinner');
  if (spinner) spinner.hidden = connectionState === 'openFromAdmin';
  updateConnectorLocale?.(locale);
  renderConnectionState();
}

languageSelect?.addEventListener('change', () => {
  languageChosen = true;
  const nextLocale = languageSelect.value === 'zh-CN' ? 'zh-CN' : 'en';
  savePageLocale(nextLocale);
  applyLocale(nextLocale);
});

function callbackUrl(init: DeviceConnectInit, result: DeviceConnectCallback): string {
  const target = new URL(init.callbackUrl);
  target.hash = `vc_connect=${encodeURIComponent(encodeConnectCallback(result))}`;
  return target.href;
}

function remoteBroker(port: MessagePort): { broker: ProvisioningBroker; request<T>(method: DeviceConnectRequest['method'], payload: Record<string, unknown>, timeoutMs?: number): Promise<T> } {
  let sequence = 0;
  const pending = new Map<string, { resolve(value: unknown): void; reject(error: Error): void; timer: ReturnType<typeof globalThis.setTimeout> }>();
  port.addEventListener('message', (event: MessageEvent<DeviceConnectResponse>) => {
    const response = event.data;
    if (!response || response.type !== 'voicecan-connect:response' || response.version !== DEVICE_CONNECT_PROTOCOL) return;
    const operation = pending.get(response.requestId);
    if (!operation) return;
    pending.delete(response.requestId); globalThis.clearTimeout(operation.timer);
    if (response.ok) operation.resolve(response.data); else operation.reject(new Error(response.error ?? 'Remote operation failed'));
  });
  port.start();
  const request = <T>(method: DeviceConnectRequest['method'], payload: Record<string, unknown>, timeoutMs = 20_000): Promise<T> => new Promise((resolve, reject) => {
    const requestId = `connect_${Date.now()}_${sequence += 1}`;
    const timer = globalThis.setTimeout(() => { pending.delete(requestId); reject(new Error('CONNECTOR_TIMEOUT')); }, timeoutMs);
    pending.set(requestId, { resolve: (value) => resolve(value as T), reject, timer });
    port.postMessage({ type: 'voicecan-connect:request', version: DEVICE_CONNECT_PROTOCOL, requestId, method, payload } satisfies DeviceConnectRequest);
  });
  const claims = new Map<string, { provisioningSessionId: string; continuationToken: string }>();
  const broker: ProvisioningBroker = {
    claim: async ({ serialNumber, manufacturer, bluetoothName }) => {
      const data = await request<{ provisioningSessionId: string; continuationToken: string; deviceId: string; rawToken: number[]; wssUrl: string }>('claim', { serialNumber, manufacturer, ...(bluetoothName ? { bluetoothName } : {}) });
      claims.set(data.deviceId, { provisioningSessionId: data.provisioningSessionId, continuationToken: data.continuationToken });
      return { ...data, rawToken: Uint8Array.from(data.rawToken) };
    },
    reportProgress: async (payload) => { await request('progress', payload); },
    waitForOnline: async (deviceId, timeoutMs, signal) => {
      const claim = claims.get(deviceId);
      if (!claim) throw new Error('PROVISIONING_SESSION_MISSING');
      const deadline = Date.now() + timeoutMs;
      while (Date.now() < deadline) {
        signal?.throwIfAborted();
        const data = await request<{ status: string; failureCode?: string; online?: boolean }>('observe', { ...claim }, 10_000);
        if (data.status === 'failed') throw new Error(data.failureCode ?? 'PROVISIONING_FAILED');
        if (data.status === 'completed' || data.online === true) return true;
        await new Promise((resolve) => globalThis.setTimeout(resolve, provisioningStatusPollMs));
      }
      return false;
    },
    observeOnline: async (deviceId, signal) => {
      const claim = claims.get(deviceId);
      if (!claim) throw new Error('PROVISIONING_SESSION_MISSING');
      signal?.throwIfAborted();
      const data = await request<{ online: boolean }>('observe', { ...claim }, 10_000);
      signal?.throwIfAborted();
      return data.online;
    },
  };
  return { broker, request };
}

async function initialize(init: DeviceConnectInit, port: MessagePort): Promise<void> {
  if (initialized || init.version !== DEVICE_CONNECT_PROTOCOL || Date.parse(init.expiresAt) <= Date.now()) return;
  initialized = true;
  connectionState = 'connected';
  applyLocale(languageChosen ? locale : init.locale === 'zh-CN' ? 'zh-CN' : 'en');
  const remote = remoteBroker(port);
  let provisioningSessionId: string | undefined;
  let deviceId: string | undefined;
  const sendFallback = (result: 'completed' | 'failed', error?: string) => {
    const payload: DeviceConnectCallback = { version: DEVICE_CONNECT_PROTOCOL, sessionId: init.sessionId, state: init.state, result, ...(provisioningSessionId ? { provisioningSessionId } : {}), ...(deviceId ? { deviceId } : {}), ...(error ? { error: error.slice(0, 300) } : {}), completedAt: Date.now() };
    globalThis.location.replace(callbackUrl(init, payload));
  };
  const connector = await mountDeviceConnector({
    mount: connectorMount,
    broker: {
      ...remote.broker,
      claim: async (input) => {
        const claim = await remote.broker.claim(input);
        provisioningSessionId = claim.provisioningSessionId; deviceId = claim.deviceId;
        return claim;
      },
    },
    locale,
    coreModuleUrl: new URL('semantic_core.js', globalThis.location.href).href,
    compact: true,
    bleServiceUuid: init.bleServiceUuid ?? '00001a10-0000-1000-8000-00805f9b34fb',
    onProvisioned: (result) => {
      deviceId = result.deviceId;
      void remote.request('complete', { sessionId: init.sessionId, state: init.state, result: 'completed', provisioningSessionId, deviceId }, 5_000).then(() => sendFallback('completed'), () => sendFallback('completed'));
    },
    onError: (error) => {
      connectionError = error;
      renderConnectionState();
    },
  });
  updateConnectorLocale = (value) => { connector.element.locale = value; };

  const startCard = document.createElement('section');
  startCard.className = 'connect-start-card';
  const startCopy = document.createElement('div');
  startCopy.className = 'connect-start-copy';
  const startTitle = document.createElement('h2');
  startTitle.id = 'start-title';
  const startDescription = document.createElement('p');
  startDescription.id = 'start-description';
  const startButton = document.createElement('button');
  startButton.type = 'button';
  startButton.className = 'connect-start-button';
  startButton.id = 'start-button';
  startCopy.append(startTitle, startDescription);
  startCard.append(startCopy, startButton);
  connector.element.hidden = true;
  connectorMount.prepend(startCard);
  applyLocale(locale);

  let starting = false;
  connector.element.addEventListener('provisionerror', () => {
    startCard.hidden = false;
    connector.element.hidden = true;
    startButton.disabled = false;
    starting = false;
  });
  startButton.addEventListener('click', async () => {
    if (starting) return;
    starting = true;
    startButton.disabled = true;
    startCard.hidden = true;
    connector.element.hidden = false;
    connectionError = undefined;
    connectionState = 'selecting';
    renderConnectionState();
    await connector.element.startProvisioning();
    starting = false;
    startButton.disabled = false;
    if (startCard.hidden) { connectionState = 'connected'; renderConnectionState(); }
  });
  try { globalThis.opener = null; } catch { /* cross-browser hardening */ }
}

globalThis.addEventListener('message', (event: MessageEvent<DeviceConnectInit>) => {
  if (initialized || event.source !== globalThis.opener || event.data?.type !== 'voicecan-connect:init' || event.data.version !== DEVICE_CONNECT_PROTOCOL || event.ports.length !== 1) return;
  void initialize(event.data, event.ports[0]!).catch(() => {
    connectionError = new Error('Could not load the device connector. Reopen this page and try again.');
    renderConnectionState();
  });
});

if (!globalThis.opener) connectionState = 'openFromAdmin';
applyLocale(locale);
if (globalThis.opener) globalThis.opener.postMessage({ type: 'voicecan-connect:ready', version: DEVICE_CONNECT_PROTOCOL } satisfies DeviceConnectReady, '*');
