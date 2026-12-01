import { createContext, useContext, useEffect, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { userJotPortal, userJotProjectId } from '../userjot';
import { ProductButton } from './components';
import WorkspaceDialog from './WorkspaceDialog';

const sdkUrl = 'https://cdn.userjot.com/sdk/v3/uj.js';
const widgetContext = createContext(null);
let initialization;
let shutdown = Promise.resolve();

function loadScript() {
  if (typeof window.uj?.init === 'function') return Promise.resolve(window.uj);
  return new Promise((resolve, reject) => {
    const script = document.createElement('script');
    function failed() {
      clearTimeout(timer);
      script.remove();
      reject(new Error('UserJot could not be loaded.'));
    }
    const timer = window.setTimeout(failed, 12_000);
    script.src = sdkUrl;
    script.type = 'module';
    script.async = true;
    script.referrerPolicy = 'no-referrer';
    script.addEventListener('error', failed, { once: true });
    script.addEventListener('load', () => {
      if (typeof window.uj?.init !== 'function') {
        failed();
        return;
      }
      clearTimeout(timer);
      resolve(window.uj);
    }, { once: true });
    document.head.append(script);
  });
}

function userJot() {
  if (initialization) return initialization;
  const current = shutdown.then(loadScript).then(async sdk => {
    const state = await sdk.init(userJotProjectId, {
      pageContext: 'none',
      widget: {
        launcher: false,
        theme: 'light',
        whispers: false,
        notifications: { updates: 'none' },
      },
    });
    if (state?.status !== 'ready') throw new Error('UserJot could not connect. Try again in a moment.');
    return sdk;
  });
  initialization = current;
  void current.catch(() => {
    if (initialization === current) initialization = undefined;
  });
  return current;
}

export async function openUserJotWidget(target) {
  const sdk = await userJot();
  await sdk.open(target);
}

export function closeWorkspaceUserJot(clearConversationData = false) {
  const current = initialization;
  initialization = undefined;
  if (current) shutdown = current.then(sdk => sdk.destroy({ clearConversationData })).catch(() => {});
}

const sectionTitle = {
  messages: 'Contact support',
  feedback: 'Feedback',
  roadmap: 'Roadmap',
  updates: 'What’s new',
  help: 'Help center',
};

const supportFallbacks = {
  help: { to: '/help', label: 'Open help center' },
};

export function WorkspaceUserJotProvider({ children }) {
  const pending = useRef(false);
  const active = useRef(true);
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState(null);

  useEffect(() => {
    active.current = true;
    return () => {
      active.current = false;
      closeWorkspaceUserJot();
    };
  }, []);

  async function open(target, { showError = true } = {}) {
    if (pending.current) return false;
    pending.current = true;
    setBusy(true);
    try {
      const sdk = await userJot();
      if (!active.current) return false;
      await sdk.open(target);
      return active.current;
    } catch {
      if (active.current && showError) setFailure({
        section: target.to,
        target,
        title: sectionTitle[target.to] || 'Help & support',
        message: 'UserJot is temporarily unavailable. Try again in a moment.',
      });
      return false;
    } finally {
      pending.current = false;
      if (active.current) setBusy(false);
    }
  }

  const supportFallback = failure && supportFallbacks[failure.section];
  const hostedPage = failure && userJotPortal?.[failure.section];

  return (
    <widgetContext.Provider value={{ open, busy }}>
      {children}
      {failure && (
        <WorkspaceDialog title={failure.title} description={failure.message} onClose={() => setFailure(null)}>
          {close => (
            <div className="product-actions">
              {supportFallback && <Link className="product-button product-button-secondary" to={supportFallback.to} onClick={close}>{supportFallback.label}</Link>}
              {hostedPage && <a className="product-button product-button-secondary" href={hostedPage} target="_blank" rel="noreferrer">Open on UserJot</a>}
              {!supportFallback && <ProductButton styleType="secondary" onClick={() => { setFailure(null); void open(failure.target); }}>Retry UserJot</ProductButton>}
              <ProductButton styleType="secondary" onClick={close}>Close</ProductButton>
            </div>
          )}
        </WorkspaceDialog>
      )}
    </widgetContext.Provider>
  );
}

export function useWorkspaceUserJot() {
  return useContext(widgetContext);
}

export function UserJotButton({ target, onBeforeOpen, ...props }) {
  const { open, busy } = useWorkspaceUserJot();
  return <ProductButton {...props} disabled={busy || props.disabled} onClick={() => { onBeforeOpen?.(); void open(target); }} />;
}
