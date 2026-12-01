import { Check, CircleAlert, ClipboardList, Copy, LoaderCircle } from 'lucide-react';
import { createContext, useContext, useEffect, useMemo, useRef, useState } from 'react';
import ProviderLink from '../ProviderLink.jsx';
import WorkspaceDialog from './WorkspaceDialog';

export function ProductBrand() {
  return (
    <ProviderLink className="product-brand" to="/" aria-label="Forms4Web home">
      <span className="product-brand-mark"><ClipboardList size={19} strokeWidth={2.5} aria-hidden="true" /></span>
      Forms<span>4</span>Web
    </ProviderLink>
  );
}

export function profileInitials({ name, email }) {
  const parts = (name?.trim() || email || '').split(/\s+/);
  const names = parts.length > 1 ? [parts[0], parts.at(-1)] : parts;
  return names.map(part => [...part][0] ?? '').join('').toUpperCase() || '?';
}

export function ProductNotice({ error, children }) {
  if (!error && !children) return null;
  return (
    <p className={`product-notice${error ? ' product-notice-error' : ''}`} role={error ? 'alert' : 'status'}>
      {error ? <CircleAlert size={18} aria-hidden="true" /> : <Check size={18} aria-hidden="true" />}
      <span>{error ? error.message : children}</span>
    </p>
  );
}

export function ProductLoading({ label = 'Loading…' }) {
  return <p className="product-loading" role="status"><LoaderCircle size={19} aria-hidden="true" /> {label}</p>;
}

export function ProductButton({ children, styleType = 'primary', className = '', ...props }) {
  return <button type="button" className={`product-button product-button-${styleType} ${className}`} {...props}>{children}</button>;
}

export function ProductIconButton({ icon: Icon, label, danger = false, ...props }) {
  return <button type="button" className={danger ? 'product-icon-button product-icon-button-danger' : 'product-icon-button'}
    aria-label={label} title={label} {...props}><Icon size={17} aria-hidden="true" /></button>;
}

export function ProductLink({ children, styleType = 'primary', className = '', ...props }) {
  return <ProviderLink className={`product-button product-button-${styleType} ${className}`} {...props}>{children}</ProviderLink>;
}

export function ProductEmpty({ icon: Icon, heading, children, action }) {
  return (
    <div className="product-empty">
      <span className="product-empty-icon"><Icon size={29} aria-hidden="true" /></span>
      <h2>{heading}</h2>
      {children && <p>{children}</p>}
      {action}
    </div>
  );
}

export function ProductCopy({ value, label }) {
  const [state, setState] = useState('initial');
  const timer = useRef(0);
  useEffect(() => () => clearTimeout(timer.current), []);

  async function copy() {
    clearTimeout(timer.current);
    try {
      await navigator.clipboard.writeText(value);
      setState('copied');
    } catch {
      setState('failed');
    }
    timer.current = window.setTimeout(() => setState('initial'), 3000);
  }

  return (
    <ProductButton styleType="secondary" onClick={copy}>
      {state === 'copied' ? <Check size={16} aria-hidden="true" /> : <Copy size={16} aria-hidden="true" />}
      <span aria-live="polite">{state === 'copied' ? 'Copied' : state === 'failed' ? 'Select and copy the text' : label}</span>
    </ProductButton>
  );
}

export function ProductConfirm({ title, description, confirmText, triggerIcon, triggerLabel = confirmText, onConfirm, error, busy }) {
  const [open, setOpen] = useState(false);

  return (
    <>
      {triggerIcon
        ? <ProductIconButton icon={triggerIcon} label={triggerLabel} danger aria-haspopup="dialog" disabled={busy} onClick={() => setOpen(true)} />
        : <ProductButton styleType="danger" aria-haspopup="dialog" disabled={busy} onClick={() => setOpen(true)}>{confirmText}</ProductButton>}
      {open && <WorkspaceDialog title={title} description={description} size="compact" danger busy={busy} onClose={() => setOpen(false)}>
        {close => (
          <>
            <ProductNotice error={error} />
            <div className="product-actions">
              <ProductButton styleType="secondary" disabled={busy} onClick={close} data-initial-focus>Cancel</ProductButton>
              <ProductButton
                styleType="danger"
                disabled={busy}
                onClick={async () => { if (await onConfirm()) close(); }}
              >{confirmText}</ProductButton>
            </div>
          </>
        )}
      </WorkspaceDialog>}
    </>
  );
}

export function ProductSectionHeader({ title, children, action }) {
  return (
    <header className="product-section-header">
      <div><h1>{title}</h1>{children && <p>{children}</p>}</div>
      {action}
    </header>
  );
}

const dateFormat = { dateStyle: 'medium', timeStyle: 'short' };
const deviceTimeZone = new Intl.DateTimeFormat().resolvedOptions().timeZone ?? 'UTC';
const ProductTimezoneContext = createContext(deviceTimeZone);

function formatProductDate(value, formatter) {
  const date = new Date(value);
  return value && !Number.isNaN(date.getTime()) ? formatter.format(date) : '—';
}

export function ProductDateProvider({ timezone, children }) {
  const timeZone = useMemo(() => {
    if (!timezone) return deviceTimeZone;
    try {
      return new Intl.DateTimeFormat(undefined, { timeZone: timezone }).resolvedOptions().timeZone;
    } catch (error) {
      if (!(error instanceof RangeError)) throw error;
      return deviceTimeZone;
    }
  }, [timezone]);
  return <ProductTimezoneContext.Provider value={timeZone}>{children}</ProductTimezoneContext.Provider>;
}

export function useProductTimeZone() {
  return useContext(ProductTimezoneContext);
}

export function useProductDate(options = dateFormat) {
  const timeZone = useProductTimeZone();
  return useMemo(() => {
    const formatter = new Intl.DateTimeFormat(undefined, { ...options, timeZone });
    return value => formatProductDate(value, formatter);
  }, [timeZone, options]);
}
