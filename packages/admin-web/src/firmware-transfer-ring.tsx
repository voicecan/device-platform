export type TransferRingTone = 'active' | 'waiting' | 'done' | 'failed';

/**
 * Circular transfer progress with a single line of text in the middle: the live
 * speed while bytes move, and the post-transfer state (verifying, rebooting) or
 * the failure reason afterwards.
 */
export function TransferRing({ percent, label, detail, tone = 'active' }: {
  percent: number;
  label: string;
  detail?: string | undefined;
  tone?: TransferRingTone | undefined;
}) {
  const radius = 44;
  const circumference = 2 * Math.PI * radius;
  const clamped = Number.isFinite(percent) ? Math.max(0, Math.min(100, percent)) : 0;
  const offset = circumference * (1 - clamped / 100);
  return <div className={`transfer-ring is-${tone}`}>
    <svg viewBox="0 0 100 100" role="progressbar" aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(clamped)} aria-label={label}>
      <circle className="transfer-ring-track" cx="50" cy="50" r={radius}/>
      <circle className="transfer-ring-fill" cx="50" cy="50" r={radius} strokeDasharray={circumference} strokeDashoffset={offset}/>
    </svg>
    <div className="transfer-ring-center"><strong>{label}</strong>{detail ? <small>{detail}</small> : null}</div>
  </div>;
}
