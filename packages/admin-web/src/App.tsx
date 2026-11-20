import { displayDemoName } from './resource-labels.js';
import { ChangePasswordDialog } from './change-password-dialog.js';
import { RecordingLibrary } from './recording-library.js';
import { Fragment, useContext, useEffect, useRef, useState } from 'react';
import type { FormEvent, ReactNode } from 'react';
import { decodeConnectCallback } from '@voicecan/device-connect-web';
import type { DeviceConnectCallback } from '@voicecan/device-connect-web';
import { api, errorMessage, setCsrfToken, setUnauthorizedHandler } from './api.js';
import { errorCopy, initialLocale, LocaleContext, saveLocale, translate } from './i18n.js';
import type { Locale } from './i18n.js';
import { aiPageLabels, aiPages, deviceListUrl, devicePageLabels, devicePages, devicePageUrl, readAiPage, readDeviceWorkspace, urlForView, type DevicePage } from './navigation.js';
import { AdminWorkspace, labels, navGroups, resourcePaths } from './workspaces.js';
import { DeviceManagement } from './device-management.js';
import { DeviceReleaseFlow, type ReleaseTarget } from './device-release.js';
import { DeviceFleet } from './device-fleet.js';
import { Overview } from './overview.js';
import { AddDeviceDialog } from './add-device-dialog.js';
import type { View } from './workspaces.js';
import { Button, containsRevealedSecrets, DataTable, Icon, ResultPanel, SecretRevealDialog, Select, Stepper } from './ui.js';
import type { Translate } from './ui.js';
import voicecanLogo from './assets/voicecan-logo.svg?inline';

type AuthMode = 'loading' | 'setup' | 'login' | 'ready';
type SessionUser = { id: string; username: string; display_name?: string | null; role: string; membership_role?: string | null; group_id?: string | null; can_change_password: boolean; can_mutate_group: boolean };
type ConnectReturn = { phase: 'checking' | 'completed' | 'failed'; message: string; status?: string; deviceId?: string };

function viewFromLocation(): View {
  const params = new URLSearchParams(globalThis.location.search);
  const value = params.get('view');
  if (value === 'files' && readDeviceWorkspace(params).deviceId) return 'devices';
  const aiPage = readAiPage(params);
  if (aiPage) return aiPage;
  return value && Object.hasOwn(labels, value) ? value as View : 'overview';
}

function updateViewLocation(view: View, mode: 'push' | 'replace' = 'push'): void {
  const url = urlForView(globalThis.location.href, view);
  if (mode === 'push') globalThis.history.pushState({ view }, '', url);
  else globalThis.history.replaceState({ view }, '', url);
}

function oauthReturnFromLocation(): string | undefined {
  const encoded = new URLSearchParams(globalThis.location.search).get('oauth_return');
  if (!encoded) return undefined;
  try {
    const normalized = encoded.replaceAll('-', '+').replaceAll('_', '/');
    const decoded = Uint8Array.from(atob(normalized.padEnd(Math.ceil(normalized.length / 4) * 4, '=')), (character) => character.charCodeAt(0));
    const target = new URL(new TextDecoder().decode(decoded), globalThis.location.origin);
    return target.origin === globalThis.location.origin && target.pathname === '/oauth/authorize' ? target.href : undefined;
  } catch { return undefined; }
}

function takeConnectCallback(): DeviceConnectCallback | undefined {
  const fragment = new URLSearchParams(globalThis.location.hash.slice(1));
  const encoded = fragment.get('vc_connect');
  if (!encoded) return undefined;
  fragment.delete('vc_connect');
  const cleanUrl = new URL(globalThis.location.href);
  cleanUrl.hash = fragment.toString();
  globalThis.history.replaceState(globalThis.history.state, '', cleanUrl);
  const callback = decodeConnectCallback(encoded);
  if (!callback || callback.completedAt > Date.now() + 60_000 || Date.now() - callback.completedAt > 15 * 60_000) return undefined;
  const storageKey = `voicecan.connect.state.${callback.sessionId}`;
  if (globalThis.localStorage.getItem(storageKey) !== callback.state) return undefined;
  globalThis.localStorage.removeItem(storageKey);
  return callback;
}

function useTranslate(): Translate {
  const locale = useContext(LocaleContext);
  return (message, values) => translate(locale, message, values);
}

function navIcon(view: View): Parameters<typeof Icon>[0]['name'] {
  if (view === 'overview') return 'overview';
  if (view === 'devices') return 'device';
  if (view === 'files') return 'file';
  if (view === 'groups') return 'group';
  if (view === 'users') return 'user';
  if (view === 'open-platform' || view === 'connection-management' || view === 'open-platform-overview' || view === 'permission-catalog') return 'code';
  if (view === 'oauth-clients') return 'token';
  if (view === 'call-logs' || view === 'security-alerts') return 'audit';
  if (view === 'download-grants') return 'file';
  if (view === 'events' || view === 'inspector') return 'pulse';
  if (view === 'storage') return 'storage';
  if (view === 'audit') return 'audit';
  if (view === 'provision') return 'provision';
  return 'transfer';
}

export function App() {
  const [locale, setLocale] = useState<Locale>(initialLocale);
  const [mode, setMode] = useState<AuthMode>('loading');
  const modeRef = useRef(mode);
  modeRef.current = mode;
  const [health, setHealth] = useState('Checking…');
  const [notice, setNotice] = useState('Loading setup state…');
  const [user, setUser] = useState<SessionUser>();
  const [changingPassword, setChangingPassword] = useState(false);
  const [bindingHeaderActions, setBindingHeaderActions] = useState<HTMLDivElement | null>(null);
  const [view, setView] = useState<View>(viewFromLocation);
  const [deviceId, setDeviceId] = useState(() => readDeviceWorkspace(new URLSearchParams(globalThis.location.search)).deviceId);
  const [devicePage, setDevicePage] = useState(() => readDeviceWorkspace(new URLSearchParams(globalThis.location.search)).page);
  const [releaseTarget, setReleaseTarget] = useState<ReleaseTarget>();
  const [devicesRefreshToken, setDevicesRefreshToken] = useState(0);
  const pageView = view === 'provision' ? 'devices' : view;
  const aiPage = aiPages.find((page) => page === pageView);
  const navView = aiPage ? 'open-platform' : view === 'files' ? 'devices' : pageView;
  const inDeviceSection = navView === 'devices';
  const inDeviceDetails = pageView === 'devices' && Boolean(deviceId);
  const pageTitle = pageView === 'devices' ? (inDeviceDetails ? devicePageLabels[devicePage] : 'Device list') : aiPage ? aiPageLabels[aiPage] : labels[pageView];
  useEffect(() => { if (view === 'devices' && deviceId) globalThis.scrollTo({ top: 0, left: 0, behavior: 'instant' }); }, [view, deviceId, devicePage]);
  useEffect(() => { setReleaseTarget(undefined); }, [view, deviceId, devicePage, mode]);
  const [mobileNavOpen, setMobileNavOpen] = useState(false);
  const [resourceData, setResourceData] = useState<unknown>();
  const [resourcePage, setResourcePage] = useState(0);
  const [resourceCursors, setResourceCursors] = useState<readonly string[]>(['']);
  const [operationResult, setOperationResult] = useState<unknown>();
  const [secretReveal, setSecretReveal] = useState<unknown>();
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [pendingConnectReturn] = useState(takeConnectCallback);
  const [connectReturn, setConnectReturn] = useState<ConnectReturn>();
  const t: Translate = (message, values) => translate(locale, message, values);

  const refreshSession = async (): Promise<void> => {
    try {
      const ready = await fetch('/health/ready').then((response) => response.json()) as { data?: { status?: string } };
      setHealth(ready.data?.status ?? 'unknown');
      const setup = await api<{ status: string }>('/setup/status');
      if (setup.status === 'setup_pending') {
        setNotice('');
        setUser(undefined);
        setMode('setup');
        return;
      }
      try {
        const authenticatedUser = await api<SessionUser>('/auth/me');
        const refreshedCsrf = await api<{ csrf_token: string }>('/auth/csrf');
        setCsrfToken(refreshedCsrf.csrf_token);
        setUser(authenticatedUser);
        setNotice('');
        setMode('ready');
      } catch {
        setUser(undefined);
        setNotice('Setup complete. Sign in with a local account.');
        setMode('login');
      }
    } catch (sessionError) {
      setNotice(errorMessage(sessionError));
      setMode('login');
    }
  };

  const loadResource = async (selectedView: View, cursor = ''): Promise<void> => {
    const path = resourcePaths[selectedView];
    if (!path) return;
    const requestPath = cursor ? `${path}${path.includes('?') ? '&' : '?'}cursor=${encodeURIComponent(cursor)}` : path;
    setLoading(true);
    setError('');
    setOperationResult(undefined);
    try { setResourceData(await api(requestPath)); }
    catch (resourceError) { setError(errorMessage(resourceError)); setResourceData(undefined); }
    finally { setLoading(false); }
  };

  const run = async <T,>(operation: () => Promise<T>): Promise<T | undefined> => {
    setLoading(true);
    setError('');
    try {
      const response = await operation();
      setOperationResult(response);
      if (containsRevealedSecrets(response)) setSecretReveal(response);
      return response;
    } catch (operationError) {
      setError(errorMessage(operationError));
      return undefined;
    } finally { setLoading(false); }
  };

  useEffect(() => { saveLocale(locale); }, [locale]);
  useEffect(() => { void refreshSession(); }, []);
  useEffect(() => {
    setUnauthorizedHandler((path) => {
      if (path === '/auth/login' || modeRef.current !== 'ready') return;
      setUser(undefined);
      setNotice('Your session expired. Sign in again to continue.');
      setMode('login');
    });
    return () => setUnauthorizedHandler(undefined);
  }, []);
  useEffect(() => {
    if (mode !== 'ready') return;
    let stopped = false;
    const refresh = async (): Promise<void> => {
      if (stopped || globalThis.document?.visibilityState === 'hidden') return;
      try { await api('/auth/refresh', { method: 'POST', body: '{}' }); }
      catch { /* 401 moves to login; transient network errors retry on the next interval */ }
    };
    void refresh();
    const timer = globalThis.setInterval(() => void refresh(), 10 * 60_000);
    const onVisibility = (): void => { void refresh(); };
    globalThis.document?.addEventListener('visibilitychange', onVisibility);
    return () => { stopped = true; globalThis.clearInterval(timer); globalThis.document?.removeEventListener('visibilitychange', onVisibility); };
  }, [mode]);
  useEffect(() => {
    const restoreView = (): void => {
      const params = new URLSearchParams(globalThis.location.search);
      const { deviceId, page } = readDeviceWorkspace(params);
      if (params.get('view') === 'files' && deviceId) {
        globalThis.history.replaceState({ view: 'devices', deviceId }, '', devicePageUrl(globalThis.location.href, deviceId, page));
      }
      const restoredView = viewFromLocation();
      if (restoredView === 'online-api' && params.get('view') === 'open-platform') updateViewLocation(restoredView, 'replace');
      setView(restoredView);
      setDeviceId(deviceId);
      setDevicePage(page);
    };
    restoreView();
    globalThis.addEventListener('popstate', restoreView);
    return () => globalThis.removeEventListener('popstate', restoreView);
  }, []);
  useEffect(() => {
    setResourceData(undefined);
    setOperationResult(undefined);
    setError('');
    setResourcePage(0);
    setResourceCursors(['']);
    if (mode === 'ready') void loadResource(view, '');
  }, [mode, view]);
  useEffect(() => {
    if (mode !== 'ready' || !pendingConnectReturn) return;
    setView('provision');
    updateViewLocation('provision', 'replace');
    if (!pendingConnectReturn.provisioningSessionId) {
      setConnectReturn({ phase: 'failed', message: errorCopy(pendingConnectReturn.error ?? '', 'The connector returned without a provisioning session.') || 'The connector returned without a provisioning session.' });
      return;
    }
    let active = true;
    setConnectReturn({ phase: 'checking', message: 'Verifying the result with this server…' });
    void api<{ id: string; status: string; device_id?: string }>(`/provisioning-sessions/${encodeURIComponent(pendingConnectReturn.provisioningSessionId)}`).then((session) => {
      if (!active) return;
      const completed = pendingConnectReturn.result === 'completed' && session.status === 'completed';
      setConnectReturn({
        phase: completed ? 'completed' : 'failed',
        message: completed ? 'The device is online and the server confirmed binding.' : 'The connector returned, but the server reports status: {status}',
        status: session.status,
        ...(session.device_id ? { deviceId: session.device_id } : {}),
      });
    }).catch((connectError) => {
      if (active) setConnectReturn({ phase: 'failed', message: errorCopy(errorMessage(connectError)) });
    });
    return () => { active = false; };
  }, [mode, pendingConnectReturn]);

  const submitSetup = async (event: FormEvent<HTMLFormElement>): Promise<void> => {
    event.preventDefault();
    const form = event.currentTarget;
    const fields = new FormData(form);
    const data = { username: fields.get('username'), password: fields.get('password') };
    try { await api('/setup/admin', { method: 'POST', body: JSON.stringify(data) }); form.reset(); await refreshSession(); }
    catch (setupError) { setNotice(errorMessage(setupError)); }
  };

  const submitLogin = async (event: FormEvent<HTMLFormElement>): Promise<void> => {
    event.preventDefault();
    const form = event.currentTarget;
    const data = Object.fromEntries(new FormData(form));
    try {
      const authenticated = await api<{ csrf_token: string }>('/auth/login', { method: 'POST', body: JSON.stringify(data) });
      setCsrfToken(authenticated.csrf_token);
      form.reset();
      const oauthReturn = oauthReturnFromLocation();
      if (oauthReturn) { globalThis.location.assign(oauthReturn); return; }
      await refreshSession();
    } catch (loginError) { setNotice(errorMessage(loginError)); }
  };

  const logout = async (): Promise<void> => {
    try { await api('/auth/logout', { method: 'POST', body: '{}' }); }
    finally { setCsrfToken(''); setView('overview'); updateViewLocation('overview', 'replace'); await refreshSession(); }
  };

  const selectView = (nextView: View, options?: { recordingStatus?: string }): void => {
    if (nextView === 'devices') globalThis.history.pushState({ view: 'devices' }, '', deviceListUrl(globalThis.location.href));
    else if (nextView !== view) updateViewLocation(nextView);
    if (nextView === 'files' && options?.recordingStatus) {
      const url = new URL(globalThis.location.href);
      url.searchParams.set('recording_status', options.recordingStatus);
      globalThis.history.replaceState({ view: 'files' }, '', url);
    }
    setDeviceId(''); setDevicePage('details'); setView(nextView); setError(''); setOperationResult(undefined);
    setMobileNavOpen(false);
  };

  const selectDevice = (deviceId: string): void => {
    const url = devicePageUrl(globalThis.location.href, deviceId);
    globalThis.history.pushState({ view: 'devices', deviceId }, '', url);
    setDeviceId(deviceId); setDevicePage('details'); setView('devices'); setError(''); setOperationResult(undefined);
    setMobileNavOpen(false);
  };

  const selectDevicePage = (page: DevicePage): void => {
    setMobileNavOpen(false);
    if (!deviceId || page === devicePage) return;
    const url = devicePageUrl(globalThis.location.href, deviceId, page);
    globalThis.history.pushState({ view: 'devices', deviceId }, '', url);
    setDevicePage(page);
  };

  const cursorPaginated = view === 'files' || view === 'events';
  const nextResourceCursor = resourceData && typeof resourceData === 'object' && typeof (resourceData as { next_cursor?: unknown }).next_cursor === 'string'
    ? (resourceData as { next_cursor: string }).next_cursor
    : '';
  const goToPreviousResourcePage = (): void => {
    if (!cursorPaginated || resourcePage === 0) return;
    const previousPage = resourcePage - 1;
    setResourcePage(previousPage);
    void loadResource(view, resourceCursors[previousPage] ?? '');
  };
  const goToNextResourcePage = (): void => {
    if (!cursorPaginated || !nextResourceCursor) return;
    const nextPage = resourcePage + 1;
    setResourceCursors((current) => current[nextPage] === nextResourceCursor ? current : [...current.slice(0, nextPage), nextResourceCursor]);
    setResourcePage(nextPage);
    void loadResource(view, nextResourceCursor);
  };

  const isSystemAdmin = user?.role === 'system_admin';
  const isGroupAdmin = user?.membership_role === 'group_admin';
  const canManageGroup = isSystemAdmin || isGroupAdmin;
  const isViewer = !isSystemAdmin && user?.membership_role === 'viewer';

  const visibleNavGroups = navGroups
    .map((group) => ({ ...group, items: group.items.filter((item) => {
      if (isViewer) return true;
      if (item === 'users') return isSystemAdmin;
      if (item === 'groups') return canManageGroup;
      if (item === 'storage') return isSystemAdmin;
      return true;
    }) }))
    .filter((group) => group.items.length > 0);

  return <LocaleContext.Provider value={locale}>{mode === 'ready' ? <div className="app-shell admin-linear">
    <aside className={`sidebar ${mobileNavOpen ? 'sidebar-open' : ''}`}>
      <div className="brand"><div><img className="sidebar-brand-logo" src={voicecanLogo} alt="Voicecan" width={130} height={24}/><small>{t('Device platform')}</small></div><button type="button" className="sidebar-close" aria-label={t('Close navigation')} onClick={() => setMobileNavOpen(false)}><Icon name="close"/></button></div>
      <nav className="side-nav" aria-label={t('Main navigation')}>
        <section>{visibleNavGroups[0]?.items.map((item) => <Fragment key={item}>
          <button type="button" className={navView === item ? 'active' : undefined}
            aria-current={navView === item ? (item === 'open-platform' || (item === 'devices' && (inDeviceDetails || view === 'files')) ? 'location' : 'page') : undefined}
            onClick={() => selectView(item)}><Icon name={navIcon(item)}/><span>{t(labels[item])}</span>{navView === item ? <i/> : null}</button>
          {item === 'devices' && inDeviceDetails ? <ul className="side-workspace-pages" aria-label={t('Device pages')}>
            {devicePages.map((page) => <li key={page}><a href={devicePageUrl(location.href, deviceId, page).href}
              aria-current={devicePage === page ? 'page' : undefined}
              onClick={(event) => {
                if (event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
                event.preventDefault();
                selectDevicePage(page);
              }}>{t(devicePageLabels[page])}</a></li>)}
          </ul> : null}
          {item === 'open-platform' && aiPage ? <ul className="side-workspace-pages" aria-label={t('AI connection pages')}>
            {aiPages.map((page) => <li key={page}><a href={urlForView(location.href, page).href} aria-current={aiPage === page ? 'page' : undefined}
              onClick={(event) => {
                if (event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
                event.preventDefault();
                selectView(page);
              }}>{t(aiPageLabels[page])}</a></li>)}
          </ul> : null}
        </Fragment>)}</section>
        <details className="admin-navigation" open={visibleNavGroups.slice(1).some((group) => group.items.includes(view)) ? true : undefined}>
          <summary><Icon name="storage"/><span>{t('Management and advanced settings')}</span><Icon name="arrow" size={14}/></summary>
          {visibleNavGroups.slice(1).map((group) => <section key={group.label}><p>{t(group.label)}</p>{group.items.map((item) => <button type="button" key={item} className={pageView === item ? 'active' : undefined} aria-current={pageView === item ? 'page' : undefined} onClick={() => selectView(item)}><Icon name={navIcon(item)}/><span>{t(labels[item])}</span>{pageView === item ? <i/> : null}</button>)}</section>)}
        </details>
      </nav>
      <div className="sidebar-footer"><div className="server-mini"><span className={`health-dot health-${health}`}/><div><strong>{t('Device Server')}</strong><small>{t(health)}</small></div></div></div>
    </aside>
    {mobileNavOpen ? <button type="button" aria-label={t('Close navigation')} className="nav-scrim" onClick={() => setMobileNavOpen(false)}/> : null}
    <div className="app-main">
      <div className="app-header">
        <header className="app-topbar">
          <button type="button" className="mobile-menu" aria-label={t('Open navigation')} onClick={() => setMobileNavOpen(true)}><Icon name="menu"/></button>
          <nav className="breadcrumbs" aria-label={t('Breadcrumb')}>
            <span className="breadcrumb-root">{t('Voicecan device platform')}</span><span className="breadcrumb-root"><Icon name="arrow" size={14}/></span>
            {inDeviceSection ? <><span className={inDeviceDetails ? 'breadcrumb-device-root' : undefined}>{t('Devices')}</span><span className={inDeviceDetails ? 'breadcrumb-device-root' : undefined}><Icon name="arrow" size={14}/></span></> : null}
            {inDeviceDetails ? <><button type="button" onClick={() => selectView('devices')}>{t('Device list')}</button><Icon name="arrow" size={14}/></> : null}
            {aiPage ? <><span>{t('AI connections')}</span><Icon name="arrow" size={14}/></> : null}
            <strong aria-current="page">{t(pageTitle)}</strong>
          </nav>
          <div className="topbar-actions">
            <label className="language-control"><Icon name="globe" size={16}/><span className="sr-only">{t('Language')}</span><Select compact ariaLabel={t('Language')} value={locale} options={[{ value: 'zh-CN', label: '中文', lang: 'zh-CN' }, { value: 'en', label: 'English', lang: 'en' }]} onChange={(next) => setLocale(next as Locale)}/></label>
            {user ? <AccountMenu t={t} user={user} roleLabel={t(isViewer ? 'viewer' : user.role.replaceAll('_', ' '))} onProfile={() => selectView('profile')} onChangePassword={() => setChangingPassword(true)} onSignOut={() => void logout()}/> : null}
          </div>
        </header>
        {isViewer ? <div className="viewer-banner" role="status">
          <Icon name="shield" size={18}/>
          <div>
            <strong>{t('Read-only mode')}</strong>
            <span>{t('You can browse devices, recordings, and apps, and create read-only API credentials or MCP OAuth connections. Device controls and other platform changes are unavailable.')}</span>
          </div>
        </div> : null}
      </div>
      <main className="page">
        {view !== 'files' && view !== 'open-platform' && view !== 'online-api' ? <h1 className="sr-only">{t(pageTitle)}</h1> : null}
        <div className="page-actions">
          <PageActions view={pageView} t={t} onRefresh={() => void loadResource(view, resourceCursors[resourcePage] ?? '')}/>
        </div>
        {view === 'files' ? <RecordingLibrary t={t} canSync={!isViewer} locale={locale}/> : null}
        {view === 'overview' ? <Overview t={t} health={health} onNavigate={selectView} onSelectDevice={selectDevice} isSystemAdmin={user?.role === 'system_admin'} isGroupAdmin={user?.membership_role === 'group_admin'} isViewer={isViewer} hasGroup={Boolean(user?.group_id)}/> : null}
        {view === 'profile' && user ? <PersonalInformation t={t} user={user}/> : null}
        {pageView === 'devices' ? <><DeviceFleet t={t} onSelect={selectDevice} active={!deviceId} onAddDevice={canManageGroup || isViewer ? () => selectView('provision') : undefined} onReleaseDevice={isSystemAdmin && !deviceId ? () => setReleaseTarget({ id: '', name: '' }) : undefined} refreshToken={devicesRefreshToken}/>{deviceId ? <DeviceManagement key={deviceId} deviceId={deviceId} page={devicePage} onSelectPage={selectDevicePage} t={t} canEdit={canManageGroup} canRelease={isSystemAdmin} canSync={!isViewer} onDevicesRefresh={() => {}}/> : null}</> : null}
        {resourcePaths[view] ? <section className="content-card resource-card">{loading && resourceData === undefined ? <ResourceSkeleton/> : error && resourceData === undefined ? <ResultPanel result={undefined} error={error} loading={false} t={t}/> : <><DataTable data={resourceData} t={t} pageSize={cursorPaginated ? 100 : 12}/>{cursorPaginated && resourceData !== undefined ? <nav className="table-pagination" aria-label={t('Pagination')}><Button kind="ghost" disabled={resourcePage === 0 || loading} onClick={goToPreviousResourcePage}>{t('Previous')}</Button><span>{t('Page {page}', { page: resourcePage + 1 })}</span><Button kind="ghost" disabled={!nextResourceCursor || loading} onClick={goToNextResourcePage}>{t('Next')}</Button></nav> : null}</>}</section> : null}
        {!resourcePaths[view] && !['overview', 'devices', 'provision', 'files', 'profile'].includes(view) ? <AdminWorkspace headerActions={bindingHeaderActions} key={view} view={view} t={t} run={run} locale={locale} onNavigateDevice={selectDevice} canExportBackup={user?.role === 'system_admin'} isSystemAdmin={isSystemAdmin} isGroupAdmin={isGroupAdmin} readOnly={isViewer}/> : null}

        {view !== 'overview' && view !== 'provision' && (!resourcePaths[view] || operationResult !== undefined) ? <ResultPanel result={operationResult} error={error} loading={loading} t={t}/> : null}
      </main>
    </div>
    {view === 'provision' ? <AddDeviceDialog t={t} busy={loading} onClose={() => selectView('devices')} headerRef={setBindingHeaderActions}>
      <AdminWorkspace headerActions={bindingHeaderActions} view="provision" t={t} run={run} locale={locale} onNavigateDevice={selectDevice} canExportBackup={user?.role === 'system_admin'} isSystemAdmin={isSystemAdmin} isGroupAdmin={isGroupAdmin} readOnly={isViewer}/>
      {view === 'provision' && connectReturn && connectReturn.phase !== 'completed' ? <section className={`connect-return connect-return-${connectReturn.phase}`} role="status"><span>{connectReturn.phase === 'checking' ? <span className="spinner"/> : '!'}</span><div><strong>{t(connectReturn.phase === 'checking' ? 'Checking connection result' : 'Connection needs attention')}</strong><p>{t(connectReturn.message, { status: t(connectReturn.status ?? 'unknown') })}</p></div></section> : null}
      {/* The connector shows its own progress inside the dialog; a second loading row
          here only duplicated the spinner at the bottom. */}
      {error ? <BindingResult error={error} loading={false} t={t}/> : null}
    </AddDeviceDialog> : null}
    {releaseTarget && isSystemAdmin && (releaseTarget.id === '' || (releaseTarget.id === deviceId && inDeviceDetails)) ? <DeviceReleaseFlow key={releaseTarget.id || 'any'} t={t} {...(releaseTarget.id ? { target: releaseTarget } : {})} onReleased={() => setDevicesRefreshToken((value) => value + 1)} onClose={() => setReleaseTarget(undefined)}/> : null}
    {changingPassword && user?.can_change_password ? <ChangePasswordDialog t={t} onClose={() => setChangingPassword(false)} onChanged={() => { setChangingPassword(false); void refreshSession(); }}/> : null}
    {secretReveal !== undefined ? <SecretRevealDialog result={secretReveal} t={t} onClose={() => { setSecretReveal(undefined); setOperationResult(undefined); }}/>: null}
  </div> : <AuthExperience mode={mode} notice={notice} health={health} locale={locale} setLocale={setLocale} onSetup={submitSetup} onLogin={submitLogin}/>}</LocaleContext.Provider>;
}

function BindingResult({ error, loading, t }: { error: string; loading: boolean; t: Translate }) {
  const authenticationRejected = /^(?:Error:\s*)?AUTHENTICATION_REJECTED(?:$|[:\s])/m.test(error);
  if (loading || !authenticationRejected) return <ResultPanel result={undefined} error={error} loading={loading} t={t} errorTitle="Device connection did not complete"/>;

  return <div className="error-panel binding-error-panel" role="alert">
    <span className="error-mark" aria-hidden="true">!</span>
    <div>
      <strong>{t('The device rejected Bluetooth authentication')}</strong>
      <p>{t('The failure happened during the Bluetooth handshake, before Wi-Fi setup. The error code records the rejection without a more specific reason.')}</p>
      <ol>
        <li>{t('For a new binding, check that you selected the intended device and that it is in binding mode.')}</li>
        <li>{t('If this device is already bound to this server, open its details and use Connect BLE instead of starting a new binding.')}</li>
        <li>{t('If the device was bound to another platform, check its binding there before retrying.')}</li>
        <li>{t('Open Task history to continue the original binding task.')}</li>
      </ol>
      <p className="binding-error-code">{t('Error code')} <code>AUTHENTICATION_REJECTED</code></p>
    </div>
  </div>;
}

function PageActions({ view, t, onRefresh }: { view: View; t: Translate; onRefresh: () => void }) {
  if (resourcePaths[view]) return <Button kind="secondary" icon="refresh" onClick={onRefresh}>{t('Refresh')}</Button>;
  return null;
}

function AccountMenu({ t, user, roleLabel, onProfile, onChangePassword, onSignOut }: { t: Translate; user: SessionUser; roleLabel: string; onProfile: () => void; onChangePassword: () => void; onSignOut: () => void }) {
  const menu = useRef<HTMLDetailsElement>(null);
  const trigger = useRef<HTMLElement>(null);
  const close = () => {
    if (menu.current) menu.current.open = false;
  };
  useEffect(() => {
    const onOutsideClick = (event: PointerEvent): void => {
      if (event.target instanceof Node && !menu.current?.contains(event.target)) close();
    };
    document.addEventListener('pointerdown', onOutsideClick);
    return () => document.removeEventListener('pointerdown', onOutsideClick);
  }, []);
  const activate = (action: () => void): void => {
    close();
    trigger.current?.focus();
    action();
  };

  return <details className="account-menu" ref={menu} onKeyDown={(event) => {
    if (event.key === 'Escape' && menu.current?.open) {
      event.stopPropagation();
      close();
      trigger.current?.focus();
    }
  }}>
    <summary ref={trigger} className="user-chip" aria-label={t('Account menu for {username}', { username: user.username })}>
      <span aria-hidden="true">{user.username.slice(0, 1).toUpperCase()}</span>
      <div><strong>{user.username}</strong><small>{roleLabel}</small></div>
      <Icon name="arrow" size={14}/>
    </summary>
    <div className="account-menu-actions">
      <Button kind="ghost" icon="user" onClick={() => activate(onProfile)}>{t('Personal information')}</Button>
      {user.can_change_password ? <Button kind="ghost" icon="token" onClick={() => activate(onChangePassword)}>{t('Change password')}</Button> : null}
      <Button kind="ghost" icon="logout" onClick={() => activate(onSignOut)}>{t('Sign out')}</Button>
    </div>
  </details>;
}

function PersonalInformation({ t, user }: { t: Translate; user: SessionUser }) {
  return <section className="content-card account-profile">
    <h2>{t('Personal information')}</h2>
    <dl>
      <div><dt>{t('Username')}</dt><dd>{user.username}</dd></div>
      {user.display_name ? <div><dt>{t('Display name')}</dt><dd>{displayDemoName(user.id, user.display_name, t)}</dd></div> : null}
      <div><dt>{t('Role')}</dt><dd>{t(user.role.replaceAll('_', ' '))}</dd></div>
      {user.membership_role ? <div><dt>{t('Group role')}</dt><dd>{t(user.membership_role.replaceAll('_', ' '))}</dd></div> : null}
    </dl>
  </section>;
}

function AuthExperience({ mode, notice, health, locale, setLocale, onSetup, onLogin }: { mode: AuthMode; notice: string; health: string; locale: Locale; setLocale: (locale: Locale) => void; onSetup: (event: FormEvent<HTMLFormElement>) => Promise<void>; onLogin: (event: FormEvent<HTMLFormElement>) => Promise<void> }) {
  const t = useTranslate();
  const languageOptions = [{ value: 'zh-CN', label: '中文', lang: 'zh-CN' }, { value: 'en', label: 'English', lang: 'en' }] as const;
  return <main className={mode === 'setup' ? 'auth-shell auth-shell-setup' : 'auth-shell'}>
    {mode !== 'setup' ? <section className="auth-brand"><div className="auth-brand-copy"><span className="brand-kicker">VOICECAN</span><h1>{t('Quiet technology, clearly managed.')}</h1><p>{t('Connect nearby devices, protect ownership and keep every operational step visible.')}</p></div><div className="hero-device" aria-hidden="true"><span className="hero-orbit orbit-one"/><span className="hero-orbit orbit-two"/><div className="hero-device-body"><span className="hero-logo">V○</span><i/></div><div className="hero-device-clip"/></div><div className="auth-trust"><span><i className={`health-dot health-${health}`}/>{t('Server {status}', { status: t(health) })}</span><span>{t('Credentials stay on this origin')}</span></div></section> : null}
    <section className="auth-content">
      <header className="auth-top">
        <img className="auth-logo" src={voicecanLogo} alt="Voicecan" width={130} height={24}/>
        <div className="auth-language">
          <Icon name="globe" size={15}/>
          <Select compact ariaLabel={`${t('Language')} · ${locale === 'zh-CN' ? '中文' : 'English'}`} value={locale} options={languageOptions} onChange={(next) => setLocale(next as Locale)}/>
        </div>
      </header>
      <div className="auth-card">
      {mode === 'loading' ? <div className="auth-loading"><span className="spinner"/><h2>{t('Preparing your workspace')}</h2><p>{t(notice)}</p></div> : null}
      {mode === 'setup' ? <AdministratorSetup t={t} onSubmit={onSetup}/> : null}
      {mode === 'login' ? <><div className="auth-heading"><h2>{t('Welcome back')}</h2><p>{t('Sign in with a local account to manage this device server.')}</p></div><form className="auth-form" onSubmit={(event) => void onLogin(event)}><label><span>{t('Username')}</span><input name="username" autoComplete="username" required/></label><label><span>{t('Password')}</span><input name="password" type="password" autoComplete="current-password" required/></label><Button type="submit" icon="arrow">{t('Sign in')}</Button></form></> : null}
      {notice && mode !== 'loading' ? <div className="auth-notice" role="status"><span className={`health-dot health-${health}`}/>{t(errorCopy(notice))}</div> : null}
    </div></section>
  </main>;
}

function AdministratorSetup({ t, onSubmit }: { t: Translate; onSubmit: (event: FormEvent<HTMLFormElement>) => Promise<void> }) {
  const confirmation = useRef<HTMLInputElement>(null);
  const clearMismatch = () => confirmation.current?.setCustomValidity('');
  const submit = (event: FormEvent<HTMLFormElement>): void => {
    const input = confirmation.current!;
    const password = new FormData(event.currentTarget).get('password');
    if (password !== input.value) {
      event.preventDefault();
      input.setCustomValidity(t('Passwords do not match.'));
      input.reportValidity();
      return;
    }
    void onSubmit(event);
  };

  return <>
    <Stepper steps={['Check server', 'Create administrator', 'Ready']} current={1} t={t}/>
    <div className="setup-heading">
      <h1>{t('Create the first administrator')}</h1>
      <p>{t('Create the account that will manage this server.')}</p>
    </div>
    <p className="setup-access-hint">{t('Finish creating your account before opening access to this server.')}</p>
    <form className="auth-form" onSubmit={submit}>
      <label>
        <span>{t('Username')} <span className="required" aria-hidden="true">*</span></span>
        <input name="username" autoComplete="username" required/>
      </label>
      <label>
        <span>{t('Password')} <span className="required" aria-hidden="true">*</span></span>
        <input name="password" type="password" autoComplete="new-password" maxLength={256} onInput={clearMismatch} required/>
      </label>
      <label>
        <span>{t('Confirm password')} <span className="required" aria-hidden="true">*</span></span>
        <input ref={confirmation} type="password" autoComplete="new-password" maxLength={256} onInput={clearMismatch} required/>
      </label>
      <Button type="submit" icon="arrow">{t('Create administrator')}</Button>
    </form>
  </>;
}

function ResourceSkeleton() {
  return <div className="resource-skeleton" aria-hidden="true">{Array.from({ length: 6 }, (_, index) => <span key={index}/>)}</div>;
}
