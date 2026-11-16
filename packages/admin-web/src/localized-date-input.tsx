import { useEffect, useMemo, useRef, useState } from 'react';
import type { Locale } from './i18n.js';
import { Icon, type Translate } from './ui.js';

type LocalizedDateInputProps = {
  id?: string;
  value: string;
  onChange: (value: string) => void;
  locale: Locale;
  t: Translate;
  ariaLabel?: string;
  placeholder?: string;
};

const isoDatePattern = /^(\d{4})-(\d{2})-(\d{2})$/;

export function parseIsoDate(value: string): Date | null {
  const match = isoDatePattern.exec(value);
  if (!match) return null;
  const date = new Date(Number(match[1]), Number(match[2]) - 1, Number(match[3]));
  return date.getFullYear() === Number(match[1]) && date.getMonth() === Number(match[2]) - 1 && date.getDate() === Number(match[3]) ? date : null;
}

export function toIsoDate(date: Date): string {
  return [date.getFullYear(), String(date.getMonth() + 1).padStart(2, '0'), String(date.getDate()).padStart(2, '0')].join('-');
}

function monthLabel(date: Date, locale: Locale): string {
  return new Intl.DateTimeFormat(locale, { year: 'numeric', month: 'long' }).format(date);
}

function displayDate(date: Date, locale: Locale): string {
  return new Intl.DateTimeFormat(locale, { year: 'numeric', month: 'short', day: 'numeric' }).format(date);
}

function fullDate(date: Date, locale: Locale): string {
  return new Intl.DateTimeFormat(locale, { dateStyle: 'full' }).format(date);
}

function weekdayLabels(locale: Locale): string[] {
  return Array.from({ length: 7 }, (_, index) => new Intl.DateTimeFormat(locale, { weekday: 'short' }).format(new Date(2024, 0, 7 + index)));
}

function monthDays(view: Date): Array<number | null> {
  const year = view.getFullYear();
  const month = view.getMonth();
  const leading = new Date(year, month, 1).getDay();
  const count = new Date(year, month + 1, 0).getDate();
  return [...Array.from({ length: leading }, () => null), ...Array.from({ length: count }, (_, index) => index + 1)];
}

export function LocalizedDateInput({ id, value, onChange, locale, t, ariaLabel, placeholder }: LocalizedDateInputProps) {
  const [open, setOpen] = useState(false);
  const selected = parseIsoDate(value);
  const [view, setView] = useState<Date>(() => selected ?? new Date());
  const root = useRef<HTMLDivElement>(null);
  const days = useMemo(() => monthDays(view), [view]);
  const weekdays = useMemo(() => weekdayLabels(locale), [locale]);
  const today = new Date();

  useEffect(() => {
    if (!open) return;
    const close = (event: PointerEvent): void => { if (!root.current?.contains(event.target as Node)) setOpen(false); };
    const escape = (event: KeyboardEvent): void => { if (event.key === 'Escape') setOpen(false); };
    document.addEventListener('pointerdown', close);
    document.addEventListener('keydown', escape);
    return () => { document.removeEventListener('pointerdown', close); document.removeEventListener('keydown', escape); };
  }, [open]);

  const toggle = (): void => {
    if (!open) setView(selected ?? new Date());
    setOpen((current) => !current);
  };

  const moveMonth = (delta: number): void => {
    setView((current) => new Date(current.getFullYear(), current.getMonth() + delta, 1));
  };

  const select = (date: Date): void => {
    onChange(toIsoDate(date));
    setView(date);
    setOpen(false);
  };

  return <div className="localized-date-input" ref={root}>
    <button id={id} type="button" className={`localized-date-trigger${value ? '' : ' is-placeholder'}`} aria-label={ariaLabel} aria-haspopup="dialog" aria-expanded={open} onClick={toggle}>
      <span>{selected ? displayDate(selected, locale) : placeholder ?? t('Select date')}</span>
      <Icon name="clock" size={15}/>
    </button>
    {open ? <div className="localized-date-popover" role="dialog" aria-label={ariaLabel ?? t('Select date')}>
      <header className="localized-date-header">
        <button type="button" className="localized-date-nav" aria-label={t('Previous month')} onClick={() => moveMonth(-1)}><Icon name="arrow" size={15}/></button>
        <strong>{monthLabel(view, locale)}</strong>
        <button type="button" className="localized-date-nav is-next" aria-label={t('Next month')} onClick={() => moveMonth(1)}><Icon name="arrow" size={15}/></button>
      </header>
      <div className="localized-date-weekdays">{weekdays.map((weekday) => <span key={weekday}>{weekday}</span>)}</div>
      <div className="localized-date-grid">
        {days.map((day, index) => day === null ? <span key={`empty-${index}`} className="localized-date-empty"/> : <button
          key={day}
          type="button"
          className={`${selected && selected.getFullYear() === view.getFullYear() && selected.getMonth() === view.getMonth() && selected.getDate() === day ? 'is-selected' : ''} ${today.getFullYear() === view.getFullYear() && today.getMonth() === view.getMonth() && today.getDate() === day ? 'is-today' : ''}`}
          aria-label={fullDate(new Date(view.getFullYear(), view.getMonth(), day), locale)}
          aria-pressed={Boolean(selected && selected.getFullYear() === view.getFullYear() && selected.getMonth() === view.getMonth() && selected.getDate() === day)}
          onClick={() => select(new Date(view.getFullYear(), view.getMonth(), day))}
        >{day}</button>)}
      </div>
      <footer className="localized-date-footer">
        <button type="button" onClick={() => select(new Date())}>{t('Today')}</button>
        {value ? <button type="button" onClick={() => { onChange(''); setOpen(false); }}>{t('Clear date')}</button> : null}
      </footer>
    </div> : null}
  </div>;
}
