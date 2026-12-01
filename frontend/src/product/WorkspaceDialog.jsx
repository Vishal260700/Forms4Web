import { X } from 'lucide-react';
import { useEffect, useId, useRef } from 'react';
import { ProductButton } from './components';

export default function WorkspaceDialog({ title, description, children, onClose, wide = false, busy = false }) {
  const dialog = useRef(null);
  const heading = useId();
  const details = useId();

  useEffect(() => {
    const element = dialog.current;
    if (!element || element.open) return;
    element.showModal();
    (element.querySelector('[data-initial-focus]') ?? element.querySelector('h2'))?.focus({ preventScroll: true });
  }, []);

  return (
    <dialog
      ref={dialog}
      className={`product-dialog product-workspace-dialog${wide ? ' product-workspace-dialog-wide' : ''}`}
      aria-labelledby={heading}
      aria-describedby={description ? details : undefined}
      onCancel={event => { if (busy) event.preventDefault(); }}
      onClose={onClose}
    >
      <header className="product-workspace-dialog-head">
        <div>
          <h2 id={heading} tabIndex={-1}>{title}</h2>
          {description && <p id={details}>{description}</p>}
        </div>
        <ProductButton
          className="product-workspace-dialog-close"
          styleType="secondary"
          aria-label="Close dialog"
          disabled={busy}
          onClick={() => dialog.current?.close()}
        ><X size={18} aria-hidden="true" /></ProductButton>
      </header>
      <div className="product-workspace-dialog-body">{children(() => dialog.current?.close())}</div>
    </dialog>
  );
}
