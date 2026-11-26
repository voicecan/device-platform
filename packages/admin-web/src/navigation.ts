import type { View } from './workspaces.js';
import { initialRecordingFilters, readRecordingFilters, writeRecordingFilters } from './recording-query.js';

const bindingFlowSearchParams = ['binding_intent', 'binding_path', 'binding_path_locked', 'binding_address_review'] as const;

export const devicePages = ['details', 'recordings', 'diagnostics', 'firmware'] as const;
export type DevicePage = typeof devicePages[number];
export const devicePageLabels: Record<DevicePage, string> = {
  details: 'Device details',
  recordings: 'Recording files',
  diagnostics: 'Connection diagnostics',
  firmware: 'Firmware upgrade',
};
// The WhatsApp automation example keeps its route but is no longer a top-level tab:
// it is a demonstration of the REST API, linked from Agent Access.
export const aiPages = ['open-platform', 'connection-management'] as const satisfies readonly View[];
export type AiPage = typeof aiPages[number];
export const aiPageLabels: Record<AiPage, string> = {
  'open-platform': 'Agent Access',
  'connection-management': 'Advanced',
};

export function readAiPage(params: URLSearchParams): AiPage | undefined {
  const view = params.get('view');
  return aiPages.find((candidate) => candidate === view);
}

export function readDeviceWorkspace(params: URLSearchParams): { deviceId: string; page: DevicePage } {
  if (params.get('view') === 'files') {
    const deviceId = params.get('recording_device') ?? '';
    return { deviceId, page: deviceId ? 'recordings' : 'details' };
  }
  if (params.get('view') !== 'devices') return { deviceId: '', page: 'details' };
  const deviceId = params.get('device') ?? '';
  const page = params.get('device_page');
  return { deviceId, page: (deviceId ? devicePages.find((candidate) => candidate === page) : undefined) ?? 'details' };
}

export function urlForView(currentHref: string, view: View): URL {
  const url = new URL(currentHref);
  const currentView = url.searchParams.get('view') ?? 'overview';

  if (view === 'overview') url.searchParams.delete('view');
  else url.searchParams.set('view', view);

  if (view !== 'devices') {
    url.searchParams.delete('device');
    url.searchParams.delete('device_page');
  }
  if (view !== currentView) {
    writeRecordingFilters(url.searchParams, initialRecordingFilters);
    url.searchParams.delete('analyze_recording');
  }
  url.searchParams.delete('ai_path');

  // Binding intents belong to one visit of the provisioning workspace. Clear
  // them both when leaving that workspace and when starting a fresh visit.
  if (currentView !== 'provision' || view !== 'provision') {
    for (const parameter of bindingFlowSearchParams) url.searchParams.delete(parameter);
  }

  return url;
}

/** Start a new binding flow without the previous task or its launch fragment. */
export function newBindingPathUrl(currentHref: string, path: 'app' | 'web'): URL {
  const url = new URL('/admin', currentHref);
  url.searchParams.set('view', 'provision');
  url.searchParams.set('binding_path', path);
  return url;
}

/** Restoring history never reuses launch fragments, device links, or another task's flow state. */
export function bindingTaskUrl(currentHref: string, intentId: string, path: 'app' | 'web'): URL {
  const url = newBindingPathUrl(currentHref, path);
  url.searchParams.set('binding_intent', intentId);
  url.searchParams.set('binding_path_locked', '1');
  return url;
}

/** A list entry never restores a selected device or a provisioning authorization. */
export function deviceListUrl(currentHref: string): URL {
  const url = urlForView(currentHref, 'devices');
  url.searchParams.delete('device');
  url.searchParams.delete('device_page');
  url.searchParams.delete('analyze_recording');
  writeRecordingFilters(url.searchParams, initialRecordingFilters);
  url.hash = '';
  return url;
}

export function devicePageUrl(currentHref: string, deviceId: string, page: DevicePage = 'details'): URL {
  const previous = new URL(currentHref);
  const sameDevice = readDeviceWorkspace(previous.searchParams).deviceId === deviceId;
  const url = urlForView(currentHref, 'devices');
  url.searchParams.set('device', deviceId);
  if (page === 'details') url.searchParams.delete('device_page');
  else url.searchParams.set('device_page', page);

  const filters = sameDevice ? readRecordingFilters(previous.searchParams) : initialRecordingFilters;
  writeRecordingFilters(url.searchParams, { ...filters, device: '' });
  const recording = sameDevice && page === 'recordings' ? previous.searchParams.get('analyze_recording') : null;
  if (recording) url.searchParams.set('analyze_recording', recording);
  else url.searchParams.delete('analyze_recording');
  return url;
}
