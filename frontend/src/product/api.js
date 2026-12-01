import { useCallback, useEffect, useState } from 'react';

export class ProductApiError extends Error {
  constructor(message, status) {
    super(message);
    this.name = 'ProductApiError';
    this.status = status;
  }
}

export async function productApi(path, { body, method = 'GET', signal } = {}) {
  const multipart = body instanceof FormData;
  const response = await fetch(`/api${path}`, {
    method,
    signal,
    credentials: 'same-origin',
    headers: {
      Accept: 'application/json',
      ...(body !== undefined && !multipart ? { 'Content-Type': 'application/json' } : {}),
    },
    body: body === undefined || multipart ? body : JSON.stringify(body),
  });

  if (response.status === 204) return null;
  const result = response.headers.get('content-type')?.includes('application/json')
    ? await response.json()
    : null;

  if (!response.ok || result === null || result.success === false) {
    const message = typeof result?.error === 'string' ? result.error : result?.message;
    throw new ProductApiError(message || 'The service could not complete the request. Try again.', response.status);
  }
  return result;
}

export function useProductResource(path, scope, refreshInterval = 0, request) {
  const [revision, setRevision] = useState(0);
  const [state, setState] = useState({});
  const reload = useCallback(() => setRevision((value) => value + 1), []);

  useEffect(() => {
    if (!path) return;
    const controller = new AbortController();
    let timer;
    let loading = false;
    const dynamicRefresh = typeof refreshInterval === 'function';
    let refreshDelay = dynamicRefresh ? 0 : refreshInterval;

    async function load() {
      if (loading || controller.signal.aborted) return;
      loading = true;
      try {
        const data = await productApi(path, { ...request, signal: controller.signal });
        if (dynamicRefresh) refreshDelay = refreshInterval(data);
        if (!controller.signal.aborted) setState({ path, scope, revision, data });
      } catch (error) {
        if (dynamicRefresh) refreshDelay = refreshInterval(undefined, error);
        if (!controller.signal.aborted) setState((previous) => {
          const sameScope = previous.path === path && previous.scope === scope;
          const sessionChanged = error.status === 401 || error.status === 409;
          const data = refreshDelay && sameScope && !sessionChanged ? previous.data : undefined;
          return { path, scope, revision, error, data };
        });
      } finally {
        loading = false;
        if (refreshDelay && !document.hidden && !controller.signal.aborted) timer = window.setTimeout(load, refreshDelay);
      }
    }

    function onVisibilityChange() {
      clearTimeout(timer);
      if (refreshDelay && !document.hidden) void load();
    }

    if (refreshInterval) document.addEventListener('visibilitychange', onVisibilityChange);
    void load();
    return () => {
      controller.abort();
      clearTimeout(timer);
      if (refreshInterval) document.removeEventListener('visibilitychange', onVisibilityChange);
    };
  }, [path, scope, revision, refreshInterval, request]);

  const current = state.path === path && state.scope === scope && (refreshInterval || state.revision === revision) ? state : {};
  return { ...current, loading: Boolean(path) && !current.data && !current.error, reload };
}

export function useProductAction(onError) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(null);

  async function run(action) {
    setError(null);
    setBusy(true);
    try {
      await action();
      return true;
    } catch (failure) {
      setError(failure);
      onError?.(failure);
      return false;
    } finally {
      setBusy(false);
    }
  }

  return { busy, error, run, clearError: () => setError(null) };
}
