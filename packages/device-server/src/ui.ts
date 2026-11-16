export const deviceHtml = `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>Voicecan Device Binding</title><link rel="stylesheet" href="/admin/style.css"></head><body class="device-page-body"><main class="device-page"><header class="device-topbar"><div class="brand compact"><span class="brand-mark">V<span>○</span></span><div><strong>Voicecan</strong><small id="device-eyebrow">PRIVATE CORE / WEB BLUETOOTH</small></div></div><div class="topbar-actions"><label class="language-control"><span id="device-language-label" class="sr-only">Language</span><select id="device-language"><option value="zh-CN" lang="zh-CN">中文</option><option value="en" lang="en" selected>English</option></select></label><span id="device-badge" class="status-pill status-ready">Authoritative online confirmation</span></div></header><section class="device-intro"><div><p id="device-kicker" class="eyebrow">NEARBY DEVICE EXPERIENCE</p><h1 id="device-title">Bind your Voicecan device.</h1><p id="device-subtitle">A calm, guided flow for device binding and controlled transfers. Network setup is one step when needed, and sensitive credentials stay in memory on this origin.</p></div><div class="device-product" aria-hidden="true"><span class="product-ring ring-a"></span><span class="product-ring ring-b"></span><div class="product-main"><i></i><em>V○</em></div><div class="product-clip"></div></div></section><section class="device-experience"><nav id="device-flow" class="device-mode-tabs" aria-label="Device flow"><button id="device-mode-provision" type="button" class="active">Bind device</button><button id="device-mode-release" type="button">Release device</button></nav><div id="device-ui" class="device-ui-mount"><div id="device-provision-slot"></div><div id="device-transfer-slot" hidden></div><div id="device-console-slot"></div></div></section></main><script type="module" src="/device/app.js"></script></body></html>`;

export const deviceJs = `import {loadBrowserPrivateCore} from '/sdk/device-core-browser.js';import {VoicecanDeviceClient,WebBluetoothTransportFactory} from '/sdk/device-web.js';import {VoicecanProvisionerElement,VoicecanDeviceConsoleElement,VoicecanTransferOutElement,deviceUiErrorText,registerVoicecanElements} from '/sdk/device-ui.js';
const localeKey = 'voicecan.locale';
const languageSelect = document.getElementById('device-language');
const requestedLocale = new URL(location.href).searchParams.get('lang');
let savedLocale;
try { savedLocale = localStorage.getItem(localeKey); } catch { /* Storage may be blocked. */ }
const preferredLocale = requestedLocale === 'zh-CN' || requestedLocale === 'en' ? requestedLocale : savedLocale;
let locale = preferredLocale === 'zh-CN' || preferredLocale === 'en' ? preferredLocale : (/^zh(?:-|$)/i.test(navigator.language) ? 'zh-CN' : 'en');
const pageText = {
  en: {
    title: 'Bind your Voicecan device.', documentTitle: 'Voicecan Device Binding',
    subtitle: 'Bind or transfer a nearby device. Configure the network when needed. Credentials stay in memory on this page.',
    kicker: 'NEARBY DEVICE EXPERIENCE', eyebrow: 'WEB BLUETOOTH', language: 'Language', flow: 'Device flow',
    badge: 'Server confirms the connection', provision: 'Bind device', release: 'Release device'
  },
  'zh-CN': {
    title: '绑定 Voicecan 设备', documentTitle: 'Voicecan 设备绑定',
    subtitle: '绑定或转移附近的设备。需要时可配置网络。凭据仅保存在当前页面内存中。',
    kicker: '近场设备操作', eyebrow: '网页蓝牙', language: '语言', flow: '设备操作',
    badge: '以服务器确认上线为准', provision: '绑定设备', release: '释放设备'
  }
};
const localizedElements = new Set();
const setText = (id, value) => { const element = document.getElementById(id); if (element) element.textContent = value; };
let loadError;
const applyLocale = () => {
  const text = pageText[locale];
  document.documentElement.lang = locale;
  document.title = text.documentTitle;
  languageSelect.value = locale;
  document.getElementById('device-flow').setAttribute('aria-label', text.flow);
  for (const [id, value] of [
    ['device-title', text.title], ['device-subtitle', text.subtitle], ['device-kicker', text.kicker],
    ['device-eyebrow', text.eyebrow], ['device-language-label', text.language], ['device-badge', text.badge],
    ['device-mode-provision', text.provision], ['device-mode-release', text.release]
  ]) setText(id, value);
  for (const element of localizedElements) element.locale = locale;
  if (loadError) loadError.textContent = deviceUiErrorText(locale, undefined, 'Could not load the device connector. Reopen this page and try again.');
};
languageSelect.addEventListener('change', () => {
  locale = languageSelect.value === 'zh-CN' ? 'zh-CN' : 'en';
  try { localStorage.setItem(localeKey, locale); } catch { /* Storage may be blocked. */ }
  document.cookie = 'voicecan_locale=' + locale + '; Path=/; SameSite=Lax; Max-Age=31536000' + (location.protocol === 'https:' ? '; Secure' : '');
  const url = new URL(location.href);
  if (url.searchParams.has('lang')) { url.searchParams.set('lang', locale); history.replaceState(history.state, '', url); }
  applyLocale();
});
applyLocale();
const decode=(value)=>{const normalized=value.replace(/-/g,'+').replace(/_/g,'/');const binary=atob(normalized+'='.repeat((4-normalized.length%4)%4));return Uint8Array.from(binary,c=>c.charCodeAt(0))};
const protocol = await loadBrowserPrivateCore(() => import('/sdk/private/semantic_core.js')).catch((error) => {
  loadError = document.createElement('p');
  loadError.setAttribute('role', 'alert');
  document.getElementById('device-ui').append(loadError);
  applyLocale();
  throw error;
});const claims=new Map();const post=async(path,body)=>{const response=await fetch('/api/v1'+path,{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(body)});const payload=await response.json();if(!response.ok){if(payload.code==='DEVICE_ALREADY_CLAIMED'&&typeof payload.data?.device_id==='string'){location.assign('/admin?view=devices&device='+encodeURIComponent(payload.data.device_id))}throw new Error(payload.code+': '+payload.message)}return payload.data};const broker={claim:async({provisioningToken,serialNumber,manufacturer,bluetoothName})=>{const data=await post('/provisioning-sessions/claim',{provisioning_token:provisioningToken,serial_number:serialNumber,manufacturer,...(bluetoothName?{bluetooth_name:bluetoothName}:{})});claims.set(data.device_id,{provisioningSessionId:data.provisioning_session_id,continuationToken:data.continuation_token});return{provisioningSessionId:data.provisioning_session_id,continuationToken:data.continuation_token,deviceId:data.device_id,rawToken:decode(data.device_token),wssUrl:data.wss_url,recovered:Boolean(data.recovered)}},reportProgress:async({provisioningSessionId,continuationToken,stage,failureCode})=>{await post('/provisioning-sessions/'+encodeURIComponent(provisioningSessionId)+'/progress',{continuation_token:continuationToken,stage,...(failureCode?{failure_code:failureCode}:{})})},waitForOnline:async(deviceId,timeoutMs,signal)=>{const claim=claims.get(deviceId);if(!claim)throw new Error('PROVISIONING_SESSION_MISSING');const deadline=Date.now()+timeoutMs;while(Date.now()<deadline){signal?.throwIfAborted();const state=await post('/provisioning-sessions/'+encodeURIComponent(claim.provisioningSessionId)+'/observe',{continuation_token:claim.continuationToken});if(state.status==='completed')return true;if(state.status==='failed')throw new Error(state.failure_code||'PROVISIONING_FAILED');await new Promise((resolve,reject)=>{const timer=setTimeout(resolve,1000);signal?.addEventListener('abort',()=>{clearTimeout(timer);reject(signal.reason)},{once:true})})}return false},observeOnline:async(deviceId,signal)=>{const claim=claims.get(deviceId);if(!claim)throw new Error('PROVISIONING_SESSION_MISSING');signal?.throwIfAborted();const state=await post('/provisioning-sessions/'+encodeURIComponent(claim.provisioningSessionId)+'/observe',{continuation_token:claim.continuationToken});signal?.throwIfAborted();return Boolean(state.online)}};
const transferBroker={claim:async({transferToken,publicKeyJwk})=>{const id=transferToken.split('.')[0];if(!id||!transferToken.includes('.'))throw new Error('TRANSFER_OUT_TOKEN_INVALID');const data=await post('/transfer-out-sessions/'+encodeURIComponent(id)+'/claim',{transfer_token:transferToken,public_key_jwk:publicKeyJwk});return{transferSessionId:data.id,continuationToken:data.continuation_token,deviceId:data.device_id,manufacturer:data.manufacturer,serialNumber:data.serial_number,sealedDeviceToken:data.sealed_device_token,algorithm:data.algorithm}},complete:async({transferSessionId,continuationToken,serialNumber,result,failureCode})=>{await post('/transfer-out-sessions/'+encodeURIComponent(transferSessionId)+'/complete',{continuation_token:continuationToken,serial_number:serialNumber,result,...(failureCode?{failure_code:failureCode}:{})})}};
const transport=new WebBluetoothTransportFactory({advertisedServiceUuid:'__VOICECAN_BLE_SERVICE_UUID__',serviceUuid:'00001a10-0000-1000-8000-00805f9b34fb',writeCharacteristicUuid:'00002dd1-0000-1000-8000-00805f9b34fb',notifyCharacteristicUuid:'00002dd0-0000-1000-8000-00805f9b34fb'});const client=new VoicecanDeviceClient({provisioningToken:'paste-grant-in-form',broker,protocol,transport});registerVoicecanElements();const provisionSlot=document.getElementById('device-provision-slot');const transferSlot=document.getElementById('device-transfer-slot');const consoleSlot=document.getElementById('device-console-slot');const provisioner=new VoicecanProvisionerElement();provisioner.client=client;localizedElements.add(provisioner);provisionSlot.append(provisioner);provisioner.addEventListener('provisioned',()=>{const consoleElement=new VoicecanDeviceConsoleElement();consoleElement.locale=locale;consoleElement.device=provisioner.selectedDevice;localizedElements.add(consoleElement);consoleSlot.append(consoleElement)},{once:true});const transferOut=new VoicecanTransferOutElement();transferOut.client=client;transferOut.broker=transferBroker;localizedElements.add(transferOut);transferSlot.append(transferOut);const provisionMode=document.getElementById('device-mode-provision');const releaseMode=document.getElementById('device-mode-release');const selectMode=(mode)=>{const release=mode==='release';provisionSlot.hidden=release;transferSlot.hidden=!release;provisionMode.classList.toggle('active',!release);releaseMode.classList.toggle('active',release)};provisionMode.addEventListener('click',()=>selectMode('provision'));releaseMode.addEventListener('click',()=>selectMode('release'));applyLocale();`;
