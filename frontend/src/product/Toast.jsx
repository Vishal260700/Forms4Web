import { Toast } from '@base-ui/react/toast';
import { CheckCircle2, CircleAlert, Info, X } from 'lucide-react';
import { createContext, useContext, useEffect, useMemo, useState } from 'react';
import { createPortal } from 'react-dom';
import './toast.css';

const ToastContext = createContext(null);
const toastIcons = { success: CheckCircle2, error: CircleAlert, info: Info };

function useToastLayer() {
  const [layer, setLayer] = useState(null);

  useEffect(() => {
    const host = document.createElement('div');
    host.className = 'app-toast-layer';

    function placeIn(dialog) {
      const parent = dialog ?? document.body;
      if (host.parentNode === parent) return;
      host.removeAttribute('popover');
      parent.append(host);
      // Native modal dialogs make the rest of the document inert.
      if (dialog && typeof host.showPopover === 'function') {
        host.setAttribute('popover', 'manual');
        host.showPopover();
      }
    }

    const activeDialog = () => Array.from(document.querySelectorAll('dialog:modal')).at(-1);
    placeIn(activeDialog());
    setLayer(host);

    const observer = new MutationObserver(records => {
      const changedDialogs = records.filter(record => record.type === 'attributes' && record.target.matches('dialog'));
      if (!changedDialogs.length && host.isConnected) return;
      const openedDialog = changedDialogs.findLast(record => record.target.matches('dialog:modal'))?.target;
      placeIn(openedDialog ?? activeDialog());
    });
    observer.observe(document.body, { subtree: true, childList: true, attributes: true, attributeFilter: ['open'] });

    return () => {
      observer.disconnect();
      host.remove();
    };
  }, []);

  return layer;
}

function ToastNotifications({ children }) {
  const { add, toasts } = Toast.useToastManager();
  const layer = useToastLayer();
  const notify = useMemo(() => ({
    success: message => add({ title: message, type: 'success' }),
    error: (failure, fallback = 'Something went wrong. Try again.') => add({
      title: (typeof failure === 'string' ? failure : failure?.message) || fallback,
      type: 'error',
      priority: 'high',
      timeout: 8000,
    }),
    info: (message, id) => add({ id, title: message, type: 'info' }),
  }), [add]);

  return <ToastContext.Provider value={notify}>
    {children}
    {layer && createPortal(
      <Toast.Viewport className="app-toast-viewport" aria-label="Notifications">
        {toasts.map(toast => {
          const Icon = toastIcons[toast.type];
          return <Toast.Root key={toast.id} toast={toast} className="app-toast" swipeDirection="left">
            <Icon className="app-toast-icon" size={19} aria-hidden="true" />
            <Toast.Title render={<span />} className="app-toast-message" />
            <Toast.Close className="app-toast-close" aria-label="Dismiss notification"><X size={18} aria-hidden="true" /></Toast.Close>
          </Toast.Root>;
        })}
      </Toast.Viewport>,
      layer,
    )}
  </ToastContext.Provider>;
}

export function ToastProvider({ children }) {
  return <Toast.Provider limit={4}><ToastNotifications>{children}</ToastNotifications></Toast.Provider>;
}

export function useToast() {
  return useContext(ToastContext);
}
