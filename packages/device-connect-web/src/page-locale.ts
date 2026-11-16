import type { DeviceConnectLocale } from './protocol.js';

export function initialPageLocale(): DeviceConnectLocale {
  const requested = new URL(location.href).searchParams.get('lang');
  if (requested === 'en' || requested === 'zh-CN') return requested;
  try {
    const saved = localStorage.getItem('voicecan.locale');
    if (saved === 'en' || saved === 'zh-CN') return saved;
  } catch { /* A browser may block storage. */ }
  return /^zh(?:-|$)/i.test(navigator.language) ? 'zh-CN' : 'en';
}

export function savePageLocale(locale: DeviceConnectLocale): void {
  try { localStorage.setItem('voicecan.locale', locale); }
  catch { /* The selection still applies to this page. */ }
  const url = new URL(location.href);
  url.searchParams.set('lang', locale);
  history.replaceState(history.state, '', url);
}
