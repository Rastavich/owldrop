import type { ReactNode, Ref } from 'react';
import { fmtSize, pct } from '../utils';
import Icon from './Icon';

export function Segmented<T extends string>({
  label,
  options,
  value,
  onChange,
}: {
  label: string;
  options: [T, string][];
  value: T;
  onChange: (v: T) => void;
}) {
  return (
    <div className="segmented" role="group" aria-label={label}>
      {options.map(([v, text]) => (
        <button key={v} aria-pressed={v === value} onClick={() => onChange(v)}>
          {text}
        </button>
      ))}
    </div>
  );
}

export function SearchField({
  id,
  placeholder,
  value,
  onChange,
  disabled,
  ref,
}: {
  id?: string;
  placeholder: string;
  value: string;
  onChange: (v: string) => void;
  disabled?: boolean;
  ref?: Ref<HTMLInputElement>;
}) {
  return (
    <div className="search">
      <Icon name="search" size={16} />
      <input
        ref={ref}
        id={id}
        className="input"
        type="search"
        aria-label={placeholder}
        placeholder={placeholder}
        value={value}
        onChange={(e) => onChange(e.target.value)}
        disabled={disabled}
        spellCheck={false}
        autoComplete="off"
      />
    </div>
  );
}

/** Transfer progress: "<verb>… 12 MiB / 40 MiB (30%)", or bytes only when the size is unknown. */
export function Progress({ verb, done, total }: { verb: string; done: number; total: number }) {
  const p = pct(done, total);
  return (
    <div className="bar">
      <div className="track">
        <div className="fill" style={{ width: p + '%' }} />
      </div>
      {verb}… {total > 0 ? `${fmtSize(done)} / ${fmtSize(total)} (${p}%)` : fmtSize(done)}
    </div>
  );
}

/** One settings row: what it does on the left, its control on the right. */
export function Setting({
  title,
  children,
  control,
  wrap,
}: {
  title: string;
  children?: ReactNode;
  control?: ReactNode;
  wrap?: boolean; // stack a wide control under the text on phones
}) {
  return (
    <div className={'setting' + (wrap ? ' wrap' : '')}>
      <div className="text">
        <div className="title">{title}</div>
        {children && <div className="note">{children}</div>}
      </div>
      {control && <div className="ctl">{control}</div>}
    </div>
  );
}

export function Switch({
  label,
  checked,
  disabled,
  onChange,
}: {
  label: string;
  checked: boolean;
  disabled?: boolean;
  onChange: (on: boolean) => void;
}) {
  return (
    <input
      type="checkbox"
      role="switch"
      className="switch"
      aria-label={label}
      checked={checked}
      disabled={disabled}
      onChange={(e) => onChange(e.target.checked)}
    />
  );
}
