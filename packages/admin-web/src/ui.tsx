import React, { createContext, useContext, useEffect, useMemo, useRef, useState } from 'react';
import { Fragment } from 'react';
import { formatBytes } from './format.js';
import type { ReactNode } from 'react';
import { api, errorMessage } from './api.js';
import { errorCopy, LocaleContext, translate, type Locale } from './i18n.js';
import { displayDemoName } from './resource-labels.js';
import { startToastCountdown, type ToastCountdown } from './toast-timer.js';

export type Translate = (message: string, values?: Readonly<Record<string, string | number>>) => string;

type IconName = 'overview' | 'device' | 'file' | 'group' | 'user' | 'token' | 'webhook' | 'pulse' | 'storage' | 'battery' | 'wifi' | 'bluetooth' | 'usb' | 'power' | 'bell' | 'microphone' | 'stop' | 'shield' | 'clock' | 'server' | 'audit' | 'code' | 'provision' | 'transfer' | 'menu' | 'close' | 'refresh' | 'search' | 'arrow' | 'check' | 'copy' | 'logout' | 'globe' | 'edit' | 'play' | 'pause' | 'trash' | 'eye' | 'eye-off' | 'download';

const iconPaths: Record<IconName, ReactNode> = {
  overview: <><rect x="3" y="3" width="7" height="7" rx="2"/><rect x="14" y="3" width="7" height="7" rx="2"/><rect x="3" y="14" width="7" height="7" rx="2"/><rect x="14" y="14" width="7" height="7" rx="2"/></>,
  device: <><rect x="6" y="2" width="12" height="20" rx="5"/><path d="M10 18h4"/><circle cx="12" cy="6" r=".7" fill="currentColor" stroke="none"/></>,
  file: <><path d="M6 2h8l4 4v16H6z"/><path d="M14 2v5h5M9 12h6M9 16h6"/></>,
  group: <><circle cx="9" cy="8" r="3"/><circle cx="17" cy="9" r="2"/><path d="M3 20c0-4 2-6 6-6s6 2 6 6M15 15c3 0 5 2 5 5"/></>,
  user: <><circle cx="12" cy="8" r="4"/><path d="M4 22c0-5 3-8 8-8s8 3 8 8"/></>,
  token: <><circle cx="8" cy="12" r="4"/><path d="M12 12h9M17 12v3M20 12v2"/></>,
  webhook: <><circle cx="12" cy="5" r="3"/><circle cx="5" cy="17" r="3"/><circle cx="19" cy="17" r="3"/><path d="M10 7 7 14M14 7l3 7M8 17h8"/></>,
  pulse: <path d="M2 12h4l2-6 4 12 3-8 2 2h5"/>,
  storage: <><ellipse cx="12" cy="5" rx="8" ry="3"/><path d="M4 5v7c0 2 4 3 8 3s8-1 8-3V5M4 12v7c0 2 4 3 8 3s8-1 8-3v-7"/></>,
  battery: <><rect x="3" y="7" width="17" height="10" rx="2"/><path d="M20 10h2v4h-2M7 10v4M10 10v4M13 10v4"/></>,
  wifi: <><path d="M3 9c5-4 13-4 18 0M6 13c3.5-2.8 8.5-2.8 12 0M9.5 17c1.5-1 3.5-1 5 0"/><circle cx="12" cy="20" r=".8" fill="currentColor" stroke="none"/></>,
  bluetooth: <path d="m7 7 10 10-5 5V2l5 5L7 17"/>,
  usb: <path d="M12 21V3m-3 3 3-3 3 3M12 17l-5-3v-3m5 3 5-3V8M5 11h4V7H5zM17 8a2 2 0 1 0 0-4 2 2 0 0 0 0 4Z"/>,
  power: <path d="M12 3v9M6.3 6.3a8 8 0 1 0 11.4 0"/>,
  bell: <><path d="M18 8a6 6 0 1 0-12 0c0 7-3 7-3 9h18c0-2-3-2-3-9M10 21h4"/></>,
  microphone: <><rect x="9" y="3" width="6" height="12" rx="3"/><path d="M5 11a7 7 0 0 0 14 0M12 18v4M8 22h8"/></>,
  stop: <rect x="6" y="6" width="12" height="12" rx="2"/>,
  shield: <><path d="M12 3 5 6v5c0 5 2.5 8 7 10 4.5-2 7-5 7-10V6z"/><path d="m9 12 2 2 4-5"/></>,
  clock: <><circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/></>,
  server: <><rect x="4" y="3" width="16" height="7" rx="2"/><rect x="4" y="14" width="16" height="7" rx="2"/><path d="M8 7h.01M8 18h.01M12 7h5M12 18h5"/></>,
  audit: <><path d="M12 3 4 6v6c0 5 3 8 8 10 5-2 8-5 8-10V6z"/><path d="m9 12 2 2 4-5"/></>,
  code: <><path d="m8 8-4 4 4 4M16 8l4 4-4 4M14 5l-4 14"/></>,
  provision: <><path d="M12 2v4M12 18v4M4.9 4.9l2.8 2.8M16.3 16.3l2.8 2.8M2 12h4M18 12h4M4.9 19.1l2.8-2.8M16.3 7.7l2.8-2.8"/><circle cx="12" cy="12" r="4"/></>,
  transfer: <><path d="M5 7h13M14 3l4 4-4 4M19 17H6M10 13l-4 4 4 4"/></>,
  menu: <path d="M4 7h16M4 12h16M4 17h16"/>,
  close: <path d="m6 6 12 12M18 6 6 18"/>,
  refresh: <><path d="M20 7v5h-5"/><path d="M19 12a7 7 0 1 0-2 5"/></>,
  search: <><circle cx="10.5" cy="10.5" r="6.5"/><path d="m15.5 15.5 4.5 4.5"/></>,
  arrow: <path d="m9 18 6-6-6-6"/>,
  check: <path d="m5 12 4 4L19 6"/>,
  copy: <><rect x="8" y="8" width="12" height="12" rx="2"/><path d="M16 8V5a1 1 0 0 0-1-1H5a1 1 0 0 0-1 1v10a1 1 0 0 0 1 1h3"/></>,
  logout: <><path d="M10 4H5a2 2 0 0 0-2 2v12a2 2 0 0 0 2 2h5M14 8l4 4-4 4M8 12h10"/></>,
  globe: <><circle cx="12" cy="12" r="9"/><path d="M3 12h18M12 3c3 3 3 15 0 18M12 3c-3 3-3 15 0 18"/></>,
  edit: <><path d="M4 20h4L18.5 9.5a2.1 2.1 0 0 0-3-3L5 17v3z"/><path d="m13.5 6.5 3 3"/></>,
  play: <path d="m8 5 11 7-11 7z"/>,
  pause: <><path d="M8 5v14M16 5v14"/></>,
  trash: <><path d="M4 7h16M9 7V5h6v2M7 7l1 13h8l1-13M10 11v5M14 11v5"/></>,
  download: <><path d="M12 3v12"/><path d="m7 10 5 5 5-5"/><path d="M4 20h16"/></>,
  eye: <><path d="M2 12s3.6-6 10-6 10 6 10 6-3.6 6-10 6-10-6-10-6z"/><circle cx="12" cy="12" r="2.5"/></>,
  'eye-off': <><path d="M3 3l18 18M10 6.2c.6-.1 1.3-.2 2-.2 6.4 0 10 6 10 6a16 16 0 0 1-3.2 3.5M6 7.8A17 17 0 0 0 2 12s3.6 6 10 6c1.5 0 2.8-.3 4-.8"/></>,
};

export function Icon({ name, size = 18 }: { name: IconName; size?: number }) {
  return <svg className="icon" width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">{iconPaths[name]}</svg>;
}

// In a read-only workspace, actions must explicitly opt into local navigation
// or GET-only inspection. Backend authorization remains authoritative.
export const ReadOnlyActions = createContext<string | null>(null);

export function Button({ children, icon, readOnlySafe = false, kind = 'primary', className = '', ...props }: React.ButtonHTMLAttributes<HTMLButtonElement> & { icon?: IconName; readOnlySafe?: boolean; kind?: 'primary' | 'secondary' | 'ghost' | 'danger' }) {
  const readOnlyMessage = useContext(ReadOnlyActions);
  const blocked = Boolean(readOnlyMessage) && !readOnlySafe;
  return <button {...props} disabled={props.disabled || blocked} title={blocked ? readOnlyMessage ?? undefined : props.title} className={`button button-${kind} ${className}`.trim()}>{icon ? <Icon name={icon} /> : null}<span>{children}</span></button>;
}

export type SelectOption = { value: string; label: string; lang?: Locale; description?: string | undefined; meta?: string | undefined; disabled?: boolean | undefined };

export function IconButton({ icon, label, size, danger = false, readOnlySafe = false, className = '', type = 'button', ...props }: React.ButtonHTMLAttributes<HTMLButtonElement> & { icon: IconName; label: string; size?: number; danger?: boolean; readOnlySafe?: boolean }) {
  const readOnlyMessage = useContext(ReadOnlyActions);
  const blocked = Boolean(readOnlyMessage) && !readOnlySafe;
  return <button {...props} type={type} aria-label={label} title={blocked ? readOnlyMessage ?? undefined : props.title ?? label}
    disabled={props.disabled || blocked} className={`icon-button${danger ? ' icon-button-danger' : ''} ${className}`.trim()}><Icon name={icon} {...(size === undefined ? {} : { size })}/></button>;
}

export function Toast({ message, tone = 'success', durationMs = 3000, onDismiss }: {
  message: string; tone?: 'success' | 'error'; durationMs?: number; onDismiss?: () => void;
}) {
  const dismiss = useRef(onDismiss);
  dismiss.current = onDismiss;
  const countdown = useRef<ToastCountdown | undefined>(undefined);
  useEffect(() => {
    countdown.current = startToastCountdown(durationMs, () => dismiss.current?.());
    return () => countdown.current?.cancel();
  }, [message, durationMs]);
  // A failed action is worth reading: hold the message while the pointer rests on it.
  const pause = tone === 'error' ? { onMouseEnter: () => countdown.current?.pause(), onMouseLeave: () => countdown.current?.resume() } : {};
  return <div className={`toast toast-${tone}`} role={tone === 'error' ? 'alert' : 'status'} aria-live={tone === 'error' ? 'assertive' : 'polite'} {...pause}>
    <span className="toast-icon"><Icon name={tone === 'error' ? 'close' : 'check'} size={15}/></span>
    <span className="toast-message">{message}</span>
  </div>;
}

type SelectPlacement = { left: number; width: number; maxHeight: number; top?: number; bottom?: number };

export function Select({ id, value, options, onChange, placeholder, ariaLabel, ariaDescribedBy, compact = false, searchable, disabled = false }: {
  id?: string | undefined; value: string; options: readonly SelectOption[]; onChange: (value: string) => void; placeholder?: string | undefined; ariaLabel?: string | undefined; ariaDescribedBy?: string | undefined; compact?: boolean | undefined; searchable?: boolean | undefined; disabled?: boolean | undefined;
}) {
  const locale = useContext(LocaleContext);
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState('');
  const [placement, setPlacement] = useState<SelectPlacement>();
  const root = useRef<HTMLDivElement>(null);
  const selected = options.find((option) => option.value === value);
  const showSearch = searchable ?? options.length > 7;
  const normalizedQuery = query.trim().toLocaleLowerCase(locale);
  const visibleOptions = normalizedQuery ? options.filter((option) => `${option.label} ${option.description ?? ''} ${option.meta ?? ''}`.toLocaleLowerCase(locale).includes(normalizedQuery)) : options;
  const measure = (): SelectPlacement | undefined => {
    const element = root.current;
    if (!element) return undefined;
    const rect = element.getBoundingClientRect();
    const gap = 6;
    const margin = 12;
    const width = Math.min(Math.max(rect.width, compact ? 150 : 260), globalThis.innerWidth - margin * 2);
    const below = globalThis.innerHeight - rect.bottom - gap - margin;
    const above = rect.top - gap - margin;
    const upward = below < 220 && above > below;
    const maxHeight = Math.max(160, Math.min(upward ? above : below, 420));
    const left = Math.min(Math.max(compact ? rect.right - width : rect.left, margin), globalThis.innerWidth - width - margin);
    // The list is positioned against the viewport so an expanded dropdown never
    // adds scrollable height to the dialog that contains it; that used to make
    // the dialog sprout a scrollbar and shift its width.
    return upward
      ? { left, width, maxHeight, bottom: globalThis.innerHeight - rect.top + gap }
      : { left, width, maxHeight, top: rect.bottom + gap };
  };
  useEffect(() => {
    const close = (event: PointerEvent): void => { if (!root.current?.contains(event.target as Node)) setOpen(false); };
    const escape = (event: KeyboardEvent): void => { if (event.key === 'Escape') setOpen(false); };
    document.addEventListener('pointerdown', close); document.addEventListener('keydown', escape);
    return () => { document.removeEventListener('pointerdown', close); document.removeEventListener('keydown', escape); };
  }, []);
  useEffect(() => {
    if (!open) return;
    const reposition = (): void => {
      const rect = root.current?.getBoundingClientRect();
      if (!rect) return;
      if (rect.bottom < 0 || rect.top > globalThis.innerHeight) { setOpen(false); return; }
      setPlacement(measure());
    };
    reposition();
    globalThis.addEventListener('scroll', reposition, true);
    globalThis.addEventListener('resize', reposition);
    return () => { globalThis.removeEventListener('scroll', reposition, true); globalThis.removeEventListener('resize', reposition); };
  }, [open, compact, showSearch]);
  return <div ref={root} className={`select ${compact ? 'select-compact' : ''} ${open ? 'select-open' : ''}`}>
    <button id={id} type="button" className="select-trigger" aria-label={ariaLabel} aria-describedby={ariaDescribedBy} aria-haspopup="listbox" aria-expanded={open} disabled={disabled} onClick={() => { setOpen((current) => !current); setQuery(''); }}>
      <span className="select-value"><strong lang={selected?.lang}>{selected?.label ?? placeholder ?? translate(locale, 'Select an option')}</strong>{selected?.description ? <small>{selected.description}</small> : null}</span>{selected?.meta ? <span className="select-meta">{selected.meta}</span> : null}<Icon name="arrow" size={15}/>
    </button>
    {open && placement ? <div className="select-popover"
      style={{ left: placement.left, width: placement.width, maxHeight: placement.maxHeight, top: placement.top, bottom: placement.bottom, '--select-options-max': `${Math.max(120, placement.maxHeight - (showSearch ? 54 : 12))}px` } as React.CSSProperties}>
      {showSearch ? <input className="select-search" autoFocus placeholder={translate(locale, 'Search options…')} aria-label={translate(locale, 'Search options…')} value={query} onChange={(event) => setQuery(event.target.value)}/> : null}
      <div className="select-options" role="listbox" aria-label={ariaLabel}>
        {visibleOptions.map((option) => <button type="button" role="option" aria-selected={option.value === value} disabled={option.disabled} className="select-option" key={option.value} onClick={() => { onChange(option.value); setOpen(false); setQuery(''); }}>
          <span><strong lang={option.lang}>{option.label}</strong>{option.description ? <small>{option.description}</small> : null}</span>
          {option.meta ? <span className="select-option-meta">{option.meta}</span> : null}
          {option.value === value ? <Icon name="check" size={15}/> : null}
        </button>)}
        {visibleOptions.length === 0 ? <div className="select-empty">{translate(locale, 'No matching options')}</div> : null}
      </div>
    </div> : null}
  </div>;
}

export function Field({ label, hint, value, onChange, type = 'text', options, id, required = false, wide = false, placeholder, minLength, maxLength, disabled = false, children }: {
  label: string; hint?: string; value?: string; onChange?: (value: string) => void; type?: string; options?: readonly SelectOption[]; id?: string; required?: boolean; wide?: boolean; placeholder?: string; minLength?: number; maxLength?: number; disabled?: boolean; children?: ReactNode;
}) {
  return <label className={`field ${wide ? 'field-wide' : ''}`} htmlFor={id}><span className="field-label">{label}{required ? <span className="required"> *</span> : null}</span>{hint ? <span className="field-hint">{hint}</span> : null}{children ?? (options
    ? <Select id={id} ariaLabel={label} value={value ?? ''} options={options} placeholder={placeholder ?? label} disabled={disabled} onChange={(next) => onChange?.(next)}/>
    : <input id={id} value={value} type={type} required={required} minLength={minLength} maxLength={maxLength} placeholder={placeholder} disabled={disabled} autoComplete={type === 'password' ? 'off' : undefined} onChange={(event) => onChange?.(event.target.value)} />)}</label>;
}

export type DeviceWsCandidate = { url: string; host: string; preferred: boolean };

export function CredentialBackupWarning({ t, canExport, showDetails = false }: { t: Translate; canExport: boolean; showDetails?: boolean }) {
  const locale = useContext(LocaleContext);
  const [status, setStatus] = useState<{ supported: boolean; current: boolean; latest: { created_at: string; directory: string } | null }>();
  const [error, setError] = useState(false);
  const [busy, setBusy] = useState(false);
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    if (!canExport) return;
    let active = true;
    const load = (): void => { void api<typeof status>('/admin/backups/status').then((value) => { if (active) { setStatus(value); setError(false); } }, () => { if (active) setError(true); }); };
    load();
    const timer = globalThis.setInterval(load, 30_000);
    globalThis.addEventListener('voicecan:backup-saved', load);
    return () => { active = false; globalThis.clearInterval(timer); globalThis.removeEventListener('voicecan:backup-saved', load); };
  }, [canExport, attempt]);
  const save = async (): Promise<void> => {
    setBusy(true); setError(false);
    try { setStatus(await api('/admin/backups/create', { method: 'POST', body: '{}' })); }
    catch { setError(true); }
    finally { setBusy(false); }
  };
  const details = <div className="recovery-backup-details">
    <p>{t('The automatic copy is on the server computer. Download an additional copy to another secure location to protect against computer or disk loss.')}</p>
    {status?.latest ? <code>{status.latest.directory}</code> : null}
    <p>{t('The package includes the database, recovery keys and server files. Treat it as a private key: anyone with the complete package may access bound devices.')}</p>
    {canExport ? <div className="form-actions">{status?.supported !== false ? <Button kind="secondary" disabled={busy} onClick={() => void save()}>{t(busy ? 'Saving recovery copy…' : 'Save recovery copy now')}</Button> : null}<a className="button button-secondary" href="/api/v1/admin/backups/export" download>{t('Download recovery package')}</a></div> : <p>{t('Only a System Admin can download the recovery package.')}</p>}
  </div>;
  return <section className="recovery-backup field-wide" aria-label={t('Automatic recovery backup')}>
    <Icon name="shield" size={20}/><div>
      <strong>{t(error ? 'Recovery backup needs attention' : status?.supported === false ? 'Operator-managed backup required' : status?.current ? 'Recovery copy saved and verified' : 'Recovery backup is automatic')}</strong>
      <p>{t(error ? 'Could not verify the backup. Try again; an unprotected device credential will not be sent.' : status?.supported === false ? 'This deployment uses external storage or keys. Ask the administrator to prepare a recovery backup before binding.' : 'Before binding or Bluetooth maintenance, the server saves and checks the device credential and recovery keys. No manual export is needed to continue.')}</p>
      {status?.current && status.latest ? <small>{t('Last verified backup: {time}', { time: formatLocalDateTime(status.latest.created_at, locale) })}</small> : null}
      {showDetails ? details : <details><summary>{t('Backup location and optional download')}</summary>{details}</details>}
      {error ? <Button kind="secondary" onClick={() => setAttempt((value) => value + 1)}>{t('Try again')}</Button> : null}
    </div>
  </section>;
}

export function DeviceWsCandidatePicker({ candidates, value, onChange, t, canExportBackup, showBackupWarning = true }: { candidates: readonly DeviceWsCandidate[]; value: string; onChange: (value: string) => void; t: Translate; canExportBackup: boolean; showBackupWarning?: boolean }) {
  return <>{showBackupWarning ? <CredentialBackupWarning t={t} canExport={canExportBackup}/> : null}{candidates.length > 0 ? <div className="server-candidate-list"><span>{t('Detected server addresses')}</span>{candidates.map((candidate) => <button key={candidate.url} type="button" className={value === candidate.url ? 'is-selected' : ''} aria-pressed={value === candidate.url} onClick={() => onChange(candidate.url)}><Icon name="server"/><span><strong>{candidate.host}{candidate.preferred ? <em>{t('Recommended')}</em> : null}</strong><small>{candidate.url}</small></span><Icon name="arrow"/></button>)}</div> : null}</>;
}

function collectionOf(data: unknown): readonly Record<string, unknown>[] {
  if (Array.isArray(data)) return data.filter((item): item is Record<string, unknown> => Boolean(item) && typeof item === 'object');
  if (!data || typeof data !== 'object') return [];
  for (const value of Object.values(data)) {
    if (Array.isArray(value)) return value.filter((item): item is Record<string, unknown> => Boolean(item) && typeof item === 'object');
  }
  return [];
}

const secretKey = /(?:password|secret|token|ciphertext|signature|private[_-]?key)/i;
const idKey = /(?:^id$|_id$)/;
const timeKey = /_at$/i;

function safeColumns(records: readonly Record<string, unknown>[]): readonly string[] {
  const priority = ['display_name', 'name', 'username', 'sn', 'type', 'action', 'manufacturer', 'model', 'status', 'result', 'state', 'role', 'online', 'url', 'content_length', 'created_at', 'updated_at'];
  const available = new Set(records.flatMap((record) => Object.keys(record)).filter((key) => !secretKey.test(key) && !idKey.test(key) && key !== 'api_version' && key !== 'data' && key !== 'payload_json'));
  return [...priority.filter((key) => available.has(key)), ...[...available].filter((key) => !priority.includes(key) && typeof records.find((record) => record[key] !== undefined)?.[key] !== 'object')].slice(0, 7);
}

export function formatLocalDateTime(value: unknown, locale: Locale): string {
  if (value === null || value === undefined || value === '') return '—';
  const date = new Date(String(value));
  if (Number.isNaN(date.valueOf())) return String(value);
  return new Intl.DateTimeFormat(locale, { dateStyle: 'medium', timeStyle: 'medium' }).format(date);
}

function parseStructured(value: unknown): unknown {
  if (typeof value !== 'string' || !value.trim().startsWith('{') && !value.trim().startsWith('[')) return value;
  try { return JSON.parse(value) as unknown; } catch { return value; }
}

function compactStructuredValue(value: unknown, key: string, parentKey: string, t: Translate, locale: Locale): string {
  if (value === null || value === undefined || value === '') return '—';
  if (Array.isArray(value)) return t('{count} items', { count: value.length });
  if (typeof value === 'boolean') return t(value ? 'Yes' : 'No');
  if (timeKey.test(key) && Number.isFinite(Date.parse(String(value)))) return formatLocalDateTime(value, locale);
  if (typeof value === 'number' && (/(?:^|_)bytes?$/.test(key) || parentKey === 'capacity' && /^(?:total|available)$/.test(key))) return formatBytes(value);
  if (typeof value === 'number' && /ratio$/i.test(key)) return (value * 100).toLocaleString(locale, { maximumFractionDigits: 1 }) + '%';
  if (typeof value === 'number') return value.toLocaleString(locale);
  if (typeof value === 'object') return Object.entries(value as Record<string, unknown>).filter(([nestedKey]) => !secretKey.test(nestedKey)).slice(0, 3).map(([nestedKey, item]) => `${t(nestedKey.replaceAll('_', ' '))} · ${typeof item === 'object' ? '…' : compactStructuredValue(item, nestedKey, key, t, locale)}`).join(' · ');
  return typeof value === 'string' ? resourceText(key, value, t) : String(value);
}

function StructuredData({ value, t, parentKey, locale }: { value: unknown; t: Translate; parentKey: string; locale: Locale }) {
  const parsed = parseStructured(value);
  if (!parsed || typeof parsed !== 'object') return <span>{String(parsed ?? '—')}</span>;
  const entries = Object.entries(parsed as Record<string, unknown>).filter(([key]) => !secretKey.test(key));
  return <div className="structured-data">{entries.slice(0, 6).map(([key, item]) => <div key={key}><span>{t(key.replaceAll('_', ' '))}</span><strong>{compactStructuredValue(item, key, parentKey, t, locale)}</strong></div>)}{entries.length > 6 ? <small>+{entries.length - 6}</small> : null}</div>;
}

const localizedValueFields = new Set([
  'action', 'actor_type', 'channel', 'deletion_status', 'deployment_profile', 'description', 'environment', 'kind', 'media_metadata_source', 'membership_role',
  'provisioning_stage', 'registration_type', 'release_channel', 'resource', 'resource_type', 'result', 'risk', 'role', 'severity', 'source', 'stage', 'state', 'status', 'transport', 'type',
]);

function resourceText(key: string, value: string, t: Translate): string {
  return localizedValueFields.has(key) ? t(value) : value;
}

function displayValue(record: Record<string, unknown>, key: string, t: Translate, locale: Locale): ReactNode {
  const value = record[key];
  if (value === null || value === undefined || value === '') return <span className="empty-value">—</span>;
  if (typeof value === 'boolean') return t(value ? 'Yes' : 'No');
  if (timeKey.test(key) && Number.isFinite(Date.parse(String(value)))) return <time dateTime={String(value)} title={String(value)}>{formatLocalDateTime(value, locale)}</time>;
  if (typeof value === 'number' && /(?:^|_)bytes?$/.test(key)) return formatBytes(value);
  if (typeof value === 'number' && /ratio$/i.test(key)) return (value * 100).toLocaleString(locale, { maximumFractionDigits: 1 }) + '%';
  if (typeof value === 'number') return value.toLocaleString(locale);
  if (typeof value === 'object' || parseStructured(value) !== value) return <StructuredData value={value} t={t} parentKey={key} locale={locale}/>;
  if (typeof value !== 'string') return String(value);
  if (key === 'reason' && record.id === 'audit_demo_showcase') return t(value);
  const resourceId = key === 'group_name' ? record.group_id : key === 'device_name' ? record.device_id : record.user_id ?? record.id;
  return displayDemoName(resourceId, resourceText(key, value, t), t);
}

function isStatusColumn(key: string): boolean { return /status|state|enabled|online|disabled/i.test(key); }

export function DataTable({ data, t, emptyMessage, onSelect, maxRows, pageSize = 12, className = '' }: { data: unknown; t: Translate; emptyMessage?: string; onSelect?: (record: Record<string, unknown>) => void; maxRows?: number; pageSize?: number; className?: string }) {
  const locale = useContext(LocaleContext);
  const records = useMemo(() => collectionOf(data), [data]);
  const [page, setPage] = useState(0);
  const totalPages = maxRows ? 1 : Math.max(1, Math.ceil(records.length / pageSize));
  const currentPage = Math.min(page, totalPages - 1);
  const visibleRecords = maxRows ? records.slice(0, maxRows) : records.slice(currentPage * pageSize, (currentPage + 1) * pageSize);
  const columns = useMemo(() => safeColumns(records), [records]);
  const [expanded, setExpanded] = useState('');
  useEffect(() => { setPage(0); setExpanded(''); }, [records.length]);
  const details = useMemo(() => data && typeof data === 'object' && !Array.isArray(data) && !Object.values(data).some(Array.isArray)
    ? Object.entries(data).filter(([key]) => !secretKey.test(key)).slice(0, 24)
    : [], [data]);
  if (!records.length && details.length) return <dl className="detail-grid">{details.map(([key, value]) => <div key={key}><dt>{t(key.replaceAll('_', ' '))}</dt><dd>{isStatusColumn(key) ? <span className={`status-pill status-${String(value).toLowerCase().replaceAll('_', '-')}`}>{displayValue(data as Record<string, unknown>, key, t, locale)}</span> : displayValue(data as Record<string, unknown>, key, t, locale)}</dd></div>)}</dl>;
  if (!records.length) return <div className="empty-state"><div className="empty-orbit"><Icon name="pulse" size={24} /></div><h3>{t('Nothing here yet')}</h3><p>{emptyMessage ?? t('New resources will appear here when they are created.')}</p></div>;
  return <div className={`table-wrap ${className}`.trim()}><table className="data-table"><thead><tr>{columns.map((column) => <th key={column}>{t(column.replaceAll('_', ' '))}</th>)}<th><span className="sr-only">{t('Actions')}</span></th></tr></thead><tbody>{visibleRecords.map((record, index) => { const key = String(record.id ?? currentPage * pageSize + index); const isExpanded = expanded === key; return <Fragment key={key}><tr className="row-interactive" onClick={() => onSelect ? onSelect(record) : setExpanded(isExpanded ? '' : key)}>{columns.map((column) => <td key={column}>{isStatusColumn(column) ? <span className={`status-pill status-${String(record[column]).toLowerCase().replaceAll('_', '-')}`}>{displayValue(record, column, t, locale)}</span> : displayValue(record, column, t, locale)}</td>)}<td className={`row-arrow ${isExpanded ? 'is-expanded' : ''}`}><Icon name="arrow" /></td></tr>{isExpanded && !onSelect ? <tr className="table-detail-row"><td colSpan={columns.length + 1}><div className="table-record-detail"><dl>{Object.entries(record).filter(([field]) => !secretKey.test(field)).map(([field, value]) => <div key={field}><dt>{t(field.replaceAll('_', ' '))}</dt><dd>{idKey.test(field) ? <code>{String(value ?? '—')}</code> : displayValue(record, field, t, locale)}</dd></div>)}</dl></div></td></tr> : null}</Fragment>; })}</tbody></table>{maxRows && records.length > maxRows ? <div className="table-limit-note">{t('Showing the latest {count} items.', { count: maxRows })}</div> : null}{!maxRows && totalPages > 1 ? <nav className="table-pagination" aria-label={t('Pagination')}><Button readOnlySafe kind="ghost" disabled={currentPage === 0} onClick={() => setPage((value) => Math.max(0, value - 1))}>{t('Previous')}</Button><span>{t('Page {page} of {total}', { page: currentPage + 1, total: totalPages })}</span><Button readOnlySafe kind="ghost" disabled={currentPage >= totalPages - 1} onClick={() => setPage((value) => Math.min(totalPages - 1, value + 1))}>{t('Next')}</Button></nav> : null}</div>;
}

export function ResourcePicker({ label, endpoint, value, onChange, t, id, required = false, emptyLabel, selectFirst = false, disabled = false }: { label: string; endpoint: string; value: string; onChange: (value: string) => void; t: Translate; id: string; required?: boolean; emptyLabel?: string; selectFirst?: boolean; disabled?: boolean }) {
  const [items, setItems] = useState<readonly Record<string, unknown>[]>([]);
  const [state, setState] = useState<'loading' | 'ready' | 'error'>('loading');
  useEffect(() => {
    let active = true;
    void api(endpoint).then((result) => { if (active) { const loaded = collectionOf(result); setItems(loaded); setState('ready'); if (selectFirst && !value && loaded[0]?.id !== undefined) onChange(String(loaded[0].id)); } }, () => { if (active) setState('error'); });
    return () => { active = false; };
  }, [endpoint]);
  const title = (item: Record<string, unknown>): string => displayDemoName(item.user_id ?? item.id, String(item.display_name ?? item.name ?? item.username ?? item.sn ?? item.url ?? t('Unnamed resource')), t);
  const description = (item: Record<string, unknown>): string => {
    const label = title(item);
    // Devices often carry the display name as their model as well; repeating it
    // next to the label only makes the option harder to scan.
    const parts = [item.display_name ? item.sn : null, item.model ? displayDemoName(item.id, String(item.model), t) : null, item.username !== label ? item.username : null, item.role ? t(String(item.role)) : null]
      .filter((part): part is string | number => part !== null && part !== undefined && part !== '')
      .map(String)
      .filter((part, index, all) => part !== label && all.indexOf(part) === index);
    return parts.join(' · ');
  };
  const options = items.map((item) => ({ value: String(item.id), label: title(item), description: description(item) || undefined, meta: item.online === undefined ? item.status ? t(String(item.status)) : undefined : t(item.online ? 'Online' : 'Offline') }));
  return <Field label={label} id={id} required={required}><Select id={id} value={value} options={options} ariaLabel={label} searchable disabled={disabled} placeholder={state === 'loading' ? t('Loading options…') : state === 'error' ? t('Could not load options') : emptyLabel ?? t('Select')} onChange={onChange}/></Field>;
}

export function Stepper({ steps, current, t }: { steps: readonly string[]; current: number; t: Translate }) {
  return <ol className="stepper" aria-label={t('Progress')}>{steps.map((step, index) => <li key={step} className={index < current ? 'step-complete' : index === current ? 'step-current' : ''} aria-current={index === current ? 'step' : undefined}><span className="step-marker">{index < current ? <Icon name="check" size={14} /> : index + 1}</span><span>{t(step)}</span></li>)}</ol>;
}

type RevealedSecret = { label: string; value: string };
const revealedSecretKeys = new Set(['token', 'secret', 'password', 'private_key', 'private-key', 'access_token', 'refresh_token', 'device_token', 'setup_token', 'transfer_token', 'client_secret']);

function revealedSecretLabel(key: string, value: string): string {
  if (value.startsWith('vcd_app_')) return 'Application token';
  if (value.startsWith('vce_')) return 'Webhook signing secret';
  return key.replaceAll('_', ' ').replaceAll('-', ' ');
}

function collectSecrets(data: unknown, output: RevealedSecret[] = []): RevealedSecret[] {
  if (!data || typeof data !== 'object') return output;
  for (const [key, value] of Object.entries(data)) {
    if (revealedSecretKeys.has(key.toLowerCase()) && typeof value === 'string' && value) output.push({ label: revealedSecretLabel(key, value), value });
    else if (typeof value === 'object') collectSecrets(value, output);
  }
  return output;
}

export function containsRevealedSecrets(data: unknown): boolean { return collectSecrets(data).length > 0; }

export function SecretRevealDialog({ result, onClose, t }: { result: unknown; onClose: () => void; t: Translate }) {
  const secrets = useMemo(() => collectSecrets(result), [result]);
  const [copied, setCopied] = useState('');
  const [acknowledged, setAcknowledged] = useState(false);
  useEffect(() => {
    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    return () => { document.body.style.overflow = previousOverflow; };
  }, []);
  if (!secrets.length) return null;
  const copyAll = (): void => { void navigator.clipboard.writeText(secrets.map((item) => `${item.label}: ${item.value}`).join('\n')).then(() => setCopied('all')); };
  return <div className="secret-dialog-backdrop"><section className="secret-dialog" role="dialog" aria-modal="true" aria-labelledby="secret-dialog-title" aria-describedby="secret-dialog-description">
    <header><span className="secret-dialog-icon"><Icon name="shield" size={24}/></span><div><p className="eyebrow">{t('One-time credential')}</p><h2 id="secret-dialog-title">{t('Save this credential before continuing')}</h2><p id="secret-dialog-description">{t('For security, this value cannot be shown again after you close this dialog.')}</p></div></header>
    <div className="secret-dialog-values">{secrets.map((secret) => <div className="secret-dialog-value" key={secret.label}><span>{t(secret.label)}</span><code>{secret.value}</code><Button kind="secondary" icon={copied === secret.label ? 'check' : 'copy'} onClick={() => void navigator.clipboard.writeText(secret.value).then(() => setCopied(secret.label))}>{copied === secret.label ? t('Copied') : t('Copy')}</Button></div>)}</div>
    <div className="secret-dialog-actions"><Button kind="secondary" icon={copied === 'all' ? 'check' : 'copy'} onClick={copyAll}>{copied === 'all' ? t('Copied all') : t('Copy all')}</Button><label><input type="checkbox" checked={acknowledged} onChange={(event) => setAcknowledged(event.target.checked)}/><span>{t('I have stored this credential securely.')}</span></label><Button disabled={!acknowledged} onClick={onClose}>{t('Done')}</Button></div>
  </section></div>;
}

export function ResultPanel({ result, error, loading, t, errorTitle = 'The operation could not be completed' }: { result: unknown; error: string; loading: boolean; t: Translate; errorTitle?: string }) {
  const [copied, setCopied] = useState('');
  const secrets = useMemo(() => collectSecrets(result), [result]);
  useEffect(() => { setCopied(''); }, [result]);
  if (loading) return <div className="loading-panel" role="status"><span className="spinner"/><span>{t('Loading…')}</span></div>;
  if (error) return <div className="error-panel" role="alert"><span className="error-mark" aria-hidden="true">!</span><div><strong>{t(errorTitle)}</strong><p>{t(errorCopy(error))}</p></div></div>;
  if (result === undefined) return null;
  return <section className="result-panel" aria-live="polite">{secrets.length ? <div className="secret-stack"><div className="secret-warning"><strong>{t('Save this value now')}</strong><span>{t('It is displayed once and is not stored by this page.')}</span></div>{secrets.map((secret) => <div className="secret-field" key={secret.label}><span>{t(secret.label)}</span><code>{secret.value}</code><Button kind="secondary" icon={copied === secret.label ? 'check' : 'copy'} onClick={() => void navigator.clipboard.writeText(secret.value).then(() => setCopied(secret.label))}>{copied === secret.label ? t('Copied') : t('Copy')}</Button></div>)}</div> : <div className="operation-success"><span>✓</span><strong>{t('Operation completed')}</strong></div>}</section>;
}

export function FlowHeader({ eyebrow, title, description, icon }: { eyebrow: string; title: string; description: string; icon: IconName }) {
  // Page identity and description belong to App's single page header. Keep this
  // compatibility component temporarily while older workspaces are migrated.
  void eyebrow; void title; void description; void icon;
  return null;
}

export { collectionOf, errorMessage };
