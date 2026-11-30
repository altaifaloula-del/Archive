'use client';
import { ButtonHTMLAttributes, InputHTMLAttributes, ReactNode, SelectHTMLAttributes, useEffect, useId, useRef } from 'react';
import { Icon } from './icons';

export function Button({ variant = 'primary', icon, children, ...p }:
  ButtonHTMLAttributes<HTMLButtonElement> & { variant?: 'primary' | 'secondary' | 'ghost' | 'danger'; icon?: string }) {
  return (
    <button type="button" {...p} className={`btn btn-${variant} ${p.className ?? ''}`}>
      {icon && <Icon name={icon} size={18} />}{children}
    </button>
  );
}

export function Field({ label, hint, error, children }: { label: string; hint?: string; error?: string; children: (id: string) => ReactNode }) {
  const id = useId();
  return (
    <div className={`field ${error ? 'has-error' : ''}`}>
      <label htmlFor={id}>{label}</label>
      {children(id)}
      {error ? <span className="field-error">{error}</span> : hint ? <span className="field-hint">{hint}</span> : null}
    </div>
  );
}

export const Input = (p: InputHTMLAttributes<HTMLInputElement>) => <input {...p} className={`input ${p.className ?? ''}`} />;
export const Select = (p: SelectHTMLAttributes<HTMLSelectElement>) => <select {...p} className={`input ${p.className ?? ''}`} />;

export function PageHeader({ title, hint, actions }: { title: string; hint?: string; actions?: ReactNode }) {
  return (
    <header className="page-header">
      <div><h1>{title}</h1>{hint && <p>{hint}</p>}</div>
      {actions && <div className="page-actions">{actions}</div>}
    </header>
  );
}

export const Card = ({ title, children, className = '', actions }: { title?: string; children: ReactNode; className?: string; actions?: ReactNode }) => (
  <section className={`card ${className}`}>
    {(title || actions) && <div className="card-head">{title && <h2>{title}</h2>}{actions}</div>}
    {children}
  </section>
);

export const Badge = ({ tone = 'neutral', children }: { tone?: 'neutral' | 'gold' | 'success' | 'danger' | 'navy'; children: ReactNode }) =>
  <span className={`badge badge-${tone}`}>{children}</span>;

export const Alert = ({ tone = 'danger', children }: { tone?: 'danger' | 'success' | 'info'; children: ReactNode }) =>
  children ? <div className={`alert alert-${tone}`} role={tone === 'danger' ? 'alert' : 'status'}>{children}</div> : null;

export const Empty = ({ children }: { children: ReactNode }) => <p className="empty">{children}</p>;

/** Accessible modal built on <dialog>. */
export function Modal({ open, title, onClose, children, footer }:
  { open: boolean; title: string; onClose: () => void; children: ReactNode; footer?: ReactNode }) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const d = ref.current;
    if (!d) return;
    if (open && !d.open) d.showModal();
    if (!open && d.open) d.close();
  }, [open]);
  return (
    <dialog ref={ref} className="modal" onClose={onClose} aria-label={title}>
      <div className="modal-head">
        <h2>{title}</h2>
        <button type="button" className="icon-btn" onClick={onClose} aria-label="×"><Icon name="x" /></button>
      </div>
      <div className="modal-body">{children}</div>
      {footer && <div className="modal-foot">{footer}</div>}
    </dialog>
  );
}

export function Kpi({ label, value, icon }: { label: string; value: number | string; icon: string }) {
  return (
    <div className="kpi">
      <span className="kpi-icon"><Icon name={icon} /></span>
      <div><div className="kpi-value">{value}</div><div className="kpi-label">{label}</div></div>
    </div>
  );
}
