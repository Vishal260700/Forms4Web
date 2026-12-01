import { ChevronDown, Search, X } from 'lucide-react';
import { useEffect, useId, useRef, useState } from 'react';
import { ProductButton } from './components';
import './recipient-picker.css';

export default function RecipientPicker({
  label, addresses, value, onChange, limit, single = false, disabled = false, blocked, onManage, count,
}) {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState('');
  const container = useRef(null);
  const trigger = useRef(null);
  const panel = useId();
  const radioName = useId();
  const search = query.trim().toLowerCase();
  const options = addresses.filter(({ email }) => !search || email.toLowerCase().includes(search));

  useEffect(() => {
    if (!open) return;
    function dismiss(event) {
      if (!container.current?.contains(event.target)) close();
    }
    document.addEventListener('click', dismiss);
    return () => document.removeEventListener('click', dismiss);
  }, [open]);

  function close(restoreFocus = false) {
    setOpen(false);
    setQuery('');
    if (restoreFocus) trigger.current?.focus();
  }

  function choose(email, checked) {
    if (single) {
      onChange([email]);
      close(true);
    } else {
      onChange(checked ? [...value, email] : value.filter(address => address !== email));
    }
  }

  return <fieldset className="recipient-picker" disabled={disabled} ref={container}
    onKeyDown={event => {
      if (event.key !== 'Escape' || !open) return;
      event.preventDefault();
      event.stopPropagation();
      close(true);
    }}>
    <legend>{label}{count && <span className="recipient-picker-count">{count.used} / {count.limit}</span>}</legend>
    {value.length > 0 && <ul className="recipient-picker-chips" aria-label={`${label} selected addresses`}>
      {value.map(email => <li key={email}>
        <span>{email}</span>
        {!single && <button type="button" aria-label={`Remove ${email} from ${label}`} title={`Remove ${email} from ${label}`} onClick={() => {
          onChange(value.filter(address => address !== email));
          trigger.current?.focus();
        }}><X size={15} aria-hidden="true" /></button>}
      </li>)}
    </ul>}
    <ProductButton ref={trigger} className="recipient-picker-toggle" styleType="secondary" type="button"
      aria-expanded={open} aria-controls={open ? panel : undefined}
      onClick={() => open ? close() : setOpen(true)}>
      {open ? 'Hide linked addresses' : single && value.length ? 'Change address' : 'Choose linked addresses'}
      <ChevronDown size={16} aria-hidden="true" />
    </ProductButton>
    {open && <div className="recipient-picker-panel" id={panel}>
      {addresses.length > 4 && <label className="recipient-picker-search">
        <Search size={16} aria-hidden="true" />
        <input type="search" aria-label={`Filter ${label} addresses`} value={query}
          onChange={event => setQuery(event.target.value)} maxLength={254} placeholder="Find a linked address"
          onKeyDown={event => { if (event.key === 'Enter') event.preventDefault(); }} />
      </label>}
      <div className="recipient-picker-options">
        {options.map(({ email }) => {
          const selected = value.includes(email);
          const otherRoute = blocked?.get(email);
          const atLimit = !single && value.length >= limit;
          return <label className="recipient-picker-option" key={email}>
            <input type={single ? 'radio' : 'checkbox'} name={single ? radioName : undefined}
              checked={selected} disabled={!selected && Boolean(otherRoute || atLimit)}
              onChange={event => choose(email, event.target.checked)} />
            <span>{email}{otherRoute && <small>Selected in {otherRoute}</small>}</span>
          </label>;
        })}
        {!options.length && <p className="product-field-hint" role="status">{search ? 'No linked addresses match your search.' : 'No verified addresses are available.'}</p>}
      </div>
      {onManage && <ProductButton styleType="text" type="button" aria-haspopup="dialog" onClick={() => {
        close(true);
        onManage();
      }}>Manage linked emails</ProductButton>}
    </div>}
  </fieldset>;
}
