import { TriangleAlert, X } from 'lucide-react';
import { useEffect, useId, useRef } from 'react';
import './workspace-dialog.css';

export default function WorkspaceDialog({ title, description, children, footer, onClose, size, danger = false, busy = false }) {
  const dialog = useRef(null);
  const heading = useId();
  const details = useId();

  useEffect(() => {
    const element = dialog.current;
    if (!element || element.open) return;
    element.showModal();
    (element.querySelector('[data-initial-focus]') ?? element.querySelector('h2'))?.focus({ preventScroll: true });
  }, []);

  function close() {
    dialog.current?.close();
  }

  return (
    <dialog
      ref={dialog}
      className="product-dialog product-workspace-dialog"
      data-size={size}
      aria-labelledby={heading}
      aria-describedby={description ? details : undefined}
      onCancel={event => { if (busy && event.target === event.currentTarget) event.preventDefault(); }}
      onClose={event => { if (event.target === event.currentTarget) onClose?.(); }}
    >
      <header className="product-workspace-dialog-head">
        <div className="product-dialog-title">
          {danger && <span className="product-dialog-warning"><TriangleAlert size={18} aria-hidden="true" /></span>}
          <h2 id={heading} tabIndex={-1}>{title}</h2>
        </div>
        <button
          type="button"
          className="product-dialog-close"
          aria-label="Close dialog"
          disabled={busy}
          onClick={close}
        ><X size={19} aria-hidden="true" /></button>
        {description && <p id={details}>{description}</p>}
      </header>
      <div className="product-workspace-dialog-body">{children(close)}</div>
      {footer && <footer className="product-actions product-dialog-footer">{footer(close)}</footer>}
    </dialog>
  );
}
