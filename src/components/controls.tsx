import { useRef, useState, type ReactNode } from 'react';
import { toHex } from '../lib/util';

export function Section({ title, children, action }: { title: string; children: ReactNode; action?: ReactNode }) {
  return (
    <div className="section">
      <div className="section-title">
        <span>{title}</span>
        {action}
      </div>
      {children}
    </div>
  );
}

interface SliderProps {
  label: string;
  value: number;
  min: number;
  max: number;
  step?: number;
  /** Converts the stored value to the number shown in the box (e.g. 0..1 → %). */
  display?: (v: number) => number;
  parse?: (shown: number) => number;
  suffix?: string;
  onChange: (v: number) => void;
  /** Value restored by double-clicking the slider. */
  resetTo?: number;
  disabled?: boolean;
}

export function Slider({
  label,
  value,
  min,
  max,
  step = 1,
  display = (v) => v,
  parse = (v) => v,
  suffix = '',
  onChange,
  resetTo,
  disabled,
}: SliderProps) {
  const shown = display(value);
  // While the number box has focus it holds free text; otherwise it mirrors the value.
  const [text, setText] = useState<string | null>(null);
  const cancelled = useRef(false);
  // The edit belongs to whatever this slider controlled when typing started,
  // even if the selection changes before the box loses focus.
  const commitTo = useRef(onChange);
  const editing = text !== null;

  const fill = max > min ? ((value - min) / (max - min)) * 100 : 0;
  const commitText = () => {
    const n = Number.parseFloat(text ?? '');
    setText(null);
    if (cancelled.current) {
      cancelled.current = false;
      return;
    }
    if (Number.isFinite(n)) commitTo.current(clampNum(parse(n), min, max));
  };
  return (
    <div className="row">
      <label>{label}</label>
      <input
        type="range"
        aria-label={label}
        min={min}
        max={max}
        step={step}
        value={value}
        disabled={disabled}
        style={{ ['--fill' as string]: `${clampNum(fill, 0, 100)}%` }}
        onChange={(e) => onChange(Number(e.target.value))}
        onDoubleClick={() => resetTo !== undefined && onChange(resetTo)}
      />
      <input
        className="value"
        aria-label={`${label} value`}
        value={editing ? text : `${format(shown)}${suffix}`}
        disabled={disabled}
        onFocus={(e) => {
          commitTo.current = onChange;
          setText(format(shown));
          const el = e.currentTarget;
          // select() would re-focus the box if it was blurred in the meantime.
          requestAnimationFrame(() => {
            if (document.activeElement === el) el.select();
          });
        }}
        onChange={(e) => setText(e.target.value)}
        onBlur={commitText}
        onKeyDown={(e) => {
          if (e.key === 'Enter') (e.target as HTMLInputElement).blur();
          if (e.key === 'Escape') {
            cancelled.current = true;
            (e.target as HTMLInputElement).blur();
          }
        }}
      />
    </div>
  );
}

function format(v: number): string {
  if (!Number.isFinite(v)) return '0';
  const r = Math.round(v * 100) / 100;
  return String(r);
}

function clampNum(v: number, min: number, max: number) {
  return Math.min(max, Math.max(min, v));
}

export function Segmented<T extends string>({
  value,
  options,
  onChange,
  label,
}: {
  value: T;
  options: { value: T; label: ReactNode; title?: string }[];
  onChange: (v: T) => void;
  label: string;
}) {
  return (
    <div className="segmented" role="radiogroup" aria-label={label}>
      {options.map((o) => (
        <button
          key={o.value}
          type="button"
          role="radio"
          aria-checked={o.value === value}
          title={o.title}
          className={o.value === value ? 'active' : ''}
          onClick={() => onChange(o.value)}
        >
          {o.label}
        </button>
      ))}
    </div>
  );
}

export function ColorRow({ label, value, onChange }: { label: string; value: string; onChange: (v: string) => void }) {
  return (
    <div className="row two">
      <label>{label}</label>
      <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
        <input type="color" aria-label={label} value={toHex(value)} onChange={(e) => onChange(e.target.value)} />
        <span className="hint">{toHex(value)}</span>
      </div>
    </div>
  );
}
